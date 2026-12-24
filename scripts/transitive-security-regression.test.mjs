import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const root = createRequire(resolve("package.json"));
function via(parent, dependency) {
  // Some parents expose only metadata; others hide metadata but export a runtime entry.
  try {
    return createRequire(parent.resolve(`${dependency}/package.json`));
  } catch (error) {
    if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    return createRequire(parent.resolve(dependency));
  }
}
const tarRequire = via(root, "node-gyp");
const tar = tarRequire("tar");
const salesforce = createRequire(resolve("packages/app-store/salesforce/package.json"));
const faye = via(via(salesforce, "@jsforce/jsforce-node"), "faye");
const socketRequire = via(faye, "faye-websocket");
const Driver = socketRequire("websocket-driver");

function archiveEntry(path, data, type = "File") {
  const header = new tar.Header({ path, size: data.length, type, mode: 0o600, mtime: new Date(0) });
  header.encode();
  return Buffer.concat([header.block, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

async function selectedLongPath(command) {
  const directory = mkdtempSync(join(tmpdir(), "sle118-member-selection-"));
  try {
    const path = `${"a/".repeat(12_000)}fixture.txt`;
    const archive = Buffer.concat([
      archiveEntry("././@LongLink", Buffer.from(`${path}\0`), "NextFileHasLongPath"),
      archiveEntry("fixture.txt", Buffer.from("synthetic")),
      Buffer.alloc(1024),
    ]);
    assert.ok(archive.length < 32 * 1024);
    const file = join(directory, "fixture.tgz");
    const cwd = join(directory, "output");
    mkdirSync(cwd);
    writeFileSync(file, gzipSync(archive));
    const selected = [];
    await tar[command]({ file, cwd, onReadEntry: (entry) => selected.push(entry.path) }, ["selected"]);
    assert.deepEqual(selected, []);
    assert.deepEqual(readdirSync(cwd), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function request(headers = {}) {
  return {
    method: "GET",
    url: "/synthetic",
    connection: {},
    headers: {
      host: "socket.example.test",
      origin: "https://example.test",
      connection: "Upgrade",
      upgrade: "websocket",
      ...headers,
    },
  };
}

if (process.argv[2]) {
  assert.ok(["t", "x"].includes(process.argv[2]));
  await selectedLongPath(process.argv[2]);
} else {
  test("approved resolutions match the lock graph and actual dependency paths", () => {
    assert.equal(root("./package.json").resolutions.tar, "8.2.0");
    assert.equal(root("./package.json").devDependencies["node-gyp"], "13.2.0");
    assert.equal(tarRequire("node-gyp/package.json").version, "13.2.0");
    assert.equal(root("./package.json").resolutions["faye-websocket/websocket-driver"], "0.8.3");
    const graph = root("yaml").parse(readFileSync("yarn.lock", "utf8"));
    for (const [name, version] of [
      ["tar", "8.2.0"],
      ["websocket-driver", "0.8.3"],
    ]) {
      const entries = Object.values(graph).filter((entry) => entry.resolution?.startsWith(`${name}@npm:`));
      assert.equal(entries.length, 1);
      assert.equal(entries[0].version, version);
    }
    const features = createRequire(resolve("packages/features/package.json"));
    const trigger = via(features, "trigger.dev");
    const web = createRequire(resolve("apps/web/package.json"));
    const sqlite = via(via(web, "@boxyhq/saml-jackson"), "sqlite3");
    const consumers = [tarRequire, trigger, sqlite, via(sqlite, "node-gyp")];
    for (const consumer of consumers) assert.equal(consumer("tar/package.json").version, "8.2.0");
    assert.equal(via(sqlite, "node-gyp")("node-gyp/package.json").version, "13.2.0");
    assert.equal(trigger("trigger.dev/package.json").version, "4.9.10");
    const c12 = JSON.parse(readFileSync(join(dirname(trigger.resolve("c12")), "../package.json"), "utf8"));
    assert.equal(c12.dependencies.giget, "^3.2.0");
    assert.equal(socketRequire("websocket-driver/package.json").version, "0.8.3");
  });

  test("tar retains normal gzip creation, selected listing and async/sync extraction", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sle118-archive-"));
    try {
      const source = join(directory, "source");
      mkdirSync(source);
      mkdirSync(join(source, "selected"));
      writeFileSync(join(source, "selected", "fixture.txt"), "synthetic archive content");
      writeFileSync(join(source, "other.txt"), "not selected");
      const file = join(directory, "fixture.tgz");
      await tar.c({ cwd: source, file, gzip: true }, ["selected/fixture.txt", "other.txt"]);
      for (const sync of [false, true]) {
        const entries = [];
        const list = sync ? tar.listSync : tar.list;
        await list({ file, onEntry: (entry) => entries.push(entry.path) }, ["selected"]);
        assert.deepEqual(entries, ["selected/fixture.txt"]);
        const cwd = join(directory, String(sync));
        mkdirSync(cwd);
        const extract = sync ? tar.extractSync : tar.extract;
        await extract({ file, cwd }, ["selected"]);
        assert.equal(readFileSync(join(cwd, "selected", "fixture.txt"), "utf8"), "synthetic archive content");
        assert.deepEqual(readdirSync(cwd), ["selected"]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("patched SQLite extraction helper writes files synchronously and its native binding still works", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sle348-sqlite-tar-"));
    try {
      const sqlite = via(
        via(createRequire(resolve("apps/web/package.json")), "@boxyhq/saml-jackson"),
        "sqlite3"
      );
      const source = join(directory, "source");
      const output = join(directory, "output");
      mkdirSync(source);
      mkdirSync(output);
      writeFileSync(join(source, "fixture.txt"), "synthetic SQLite archive");
      const file = join(directory, "fixture.tgz");
      await tar.create({ cwd: source, file, gzip: true }, ["fixture.txt"]);
      const helper = join(dirname(sqlite.resolve("sqlite3/package.json")), "deps/extract.js");
      assert.match(readFileSync(helper, "utf8"), /tar\.extractSync\(/);
      const child = spawnSync(process.execPath, [helper, file, output], {
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr || child.stdout);
      assert.equal(readFileSync(join(output, "fixture.txt"), "utf8"), "synthetic SQLite archive");
      const { Database } = sqlite("sqlite3");
      const database = new Database(":memory:");
      try {
        const row = await new Promise((done, reject) =>
          database.get("SELECT 1 AS fixture", (error, row) => (error ? reject(error) : done(row)))
        );
        assert.deepEqual(row, { fixture: 1 });
      } finally {
        await new Promise((done, reject) => database.close((error) => (error ? reject(error) : done())));
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test(
    "node-gyp 13 installs synthetic headers from file and a checksum-verified loopback stream",
    { timeout: 30_000 },
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "sle348-node-gyp-tar-"));
      const server = createServer();
      try {
        const source = join(directory, "source");
        mkdirSync(join(source, "node-v24.21.0/include/node"), { recursive: true });
        writeFileSync(join(source, "node-v24.21.0/include/node/node.h"), "synthetic header fixture\n");
        const file = join(directory, "headers.tgz");
        await tar.create({ cwd: source, file, gzip: true }, ["node-v24.21.0"]);
        const bytes = readFileSync(file);
        const checksum = createHash("sha256").update(bytes).digest("hex");
        const requests = [];
        server.on("request", (request, response) => {
          requests.push(request.url);
          if (request.url === "/v24.21.0/node-v24.21.0-headers.tar.gz") response.end(bytes);
          else if (request.url === "/v24.21.0/SHASUMS256.txt")
            response.end(`${checksum}  node-v24.21.0-headers.tar.gz\n`);
          else {
            response.statusCode = 404;
            response.end();
          }
        });
        await new Promise((done) => server.listen(0, "127.0.0.1", done));
        const cli = join(dirname(root.resolve("node-gyp/package.json")), "bin/node-gyp.js");
        for (const mode of ["file", "stream"]) {
          const devdir = join(directory, mode);
          const args = [cli, "install", "--target=24.21.0", `--devdir=${devdir}`];
          if (mode === "file") args.push(`--tarball=${file}`);
          else args.push(`--dist-url=http://127.0.0.1:${server.address().port}`);
          await promisify(execFile)(process.execPath, args, { timeout: 10_000 });
          assert.equal(
            readFileSync(join(devdir, "24.21.0/include/node/node.h"), "utf8"),
            "synthetic header fixture\n"
          );
        }
        assert.ok(requests.includes("/v24.21.0/node-v24.21.0-headers.tar.gz"));
        assert.ok(requests.includes("/v24.21.0/SHASUMS256.txt"));
      } finally {
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
        rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  test("Trigger 4.9.10 creates a real deployment context archive with ignored files excluded", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sle348-trigger-tar-"));
    try {
      const trigger = via(createRequire(resolve("packages/features/package.json")), "trigger.dev");
      const modulePath = join(
        dirname(trigger.resolve("trigger.dev/package.json")),
        "dist/esm/deploy/archiveContext.js"
      );
      const { createContextArchive } = await import(pathToFileURL(modulePath).href);
      const source = join(directory, "source");
      mkdirSync(source);
      writeFileSync(join(source, "fixture.txt"), "synthetic deployment archive");
      writeFileSync(join(source, ".gitignore"), "ignored.txt\n");
      writeFileSync(join(source, "ignored.txt"), "excluded fixture");
      const file = join(directory, "context.tgz");
      await createContextArchive(source, file);
      const output = join(directory, "output");
      mkdirSync(output);
      await tar.extract({ file, cwd: output });
      assert.equal(readFileSync(join(output, "fixture.txt"), "utf8"), "synthetic deployment archive");
      assert.equal(readdirSync(output).includes("ignored.txt"), false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("tar rejects excessive decompression once by default using an eight-MiB memory-only fixture", async () => {
    const archive = Buffer.concat([
      archiveEntry("fixture.bin", Buffer.alloc(8 * 1024 * 1024)),
      Buffer.alloc(1024),
    ]);
    const compressed = gzipSync(archive);
    assert.ok(archive.length / compressed.length > 1000);
    const entries = [];
    const result = tar.list({ input: compressed, onEntry: (entry) => entries.push(entry.path) });
    let failures = 0;
    const rejected = result.catch((error) => {
      failures += 1;
      throw error;
    });
    await assert.rejects(
      rejected,
      (error) =>
        error.tarCode === "TAR_ABORT" &&
        error.recoverable === false &&
        /max decompression ratio exceeded/.test(error.message)
    );
    assert.equal(failures, 1);
    assert.deepEqual(entries, ["fixture.bin"]);
  });

  for (const command of ["t", "x"]) {
    test(`tar.${command}: selected long-path entries cannot exhaust the process stack`, () => {
      // A vulnerable parser can throw outside its promise; keep the comparison in a bounded child process.
      const child = spawnSync(
        process.execPath,
        ["--max-old-space-size=128", fileURLToPath(import.meta.url), command],
        { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 }
      );
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr || child.stdout);
    });
  }

  for (const draft of [75, 76]) {
    const rejected = () => {
      const headers = draft === 76 ? { "sec-websocket-key1": "12 34", "sec-websocket-key2": "56 78" } : {};
      const driver = Driver.http(request(headers), { maxLength: 1024 });
      assert.equal(driver.start(), false);
      assert.equal(driver.getState(), "closed");
      return driver;
    };
    test(`retired WebSocket draft ${draft} is rejected before text frames can be accepted`, () => {
      const driver = rejected();
      const messages = [];
      driver.on("message", (event) => messages.push(event.data));
      driver.io.write(Buffer.from([0, 0x6f, 0x6b, 0xff]));
      assert.deepEqual(messages, []);
      assert.equal(driver.getState(), "closed");
    });
    test(`retired WebSocket draft ${draft} stays rejected for an oversized length header`, () => {
      const driver = rejected();
      const messages = [];
      driver.on("message", (event) => messages.push(event.data));
      driver.io.write(Buffer.from([0x80, 0xff]));
      assert.equal(driver.getState(), "closed");
      driver.io.write(Buffer.from([0xff]));
      assert.equal(driver.getState(), "closed");
      assert.deepEqual(messages, []);
    });
  }

  test(
    "modern WebSocket handshake, text, binary and ping work entirely in memory",
    { timeout: 5000 },
    async () => {
      const server = Driver.server({ maxLength: 1024 });
      const client = Driver.client("ws://socket.example.test/synthetic");
      server.on("connect", () => server.start());
      // Real socket delivery cannot re-enter start() before its state transition completes.
      client.io.on("data", (chunk) => queueMicrotask(() => server.io.write(chunk)));
      server.io.on("data", (chunk) => queueMicrotask(() => client.io.write(chunk)));
      const opened = once(client, "open");
      client.start();
      await opened;
      let received = once(server, "message");
      client.text("synthetic");
      assert.equal((await received)[0].data, "synthetic");
      received = once(server, "message");
      client.binary(Buffer.from([1, 2, 3]));
      assert.deepEqual((await received)[0].data, Buffer.from([1, 2, 3]));
      await new Promise((done) => client.ping("probe", done));
      const closed = once(client, "close");
      client.close();
      await closed;
      assert.equal(client.getState(), "closed");
    }
  );

  test(
    "actual Faye WebSocket consumers connect and echo modern text/binary over loopback",
    { timeout: 5000 },
    async () => {
      const WebSocket = faye("faye-websocket");
      const server = createServer();
      const sockets = new Set();
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
      });
      server.on("upgrade", (request, socket, head) => {
        const peer = new WebSocket(request, socket, head);
        peer.on("message", (event) => peer.send(event.data));
      });
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const client = new WebSocket.Client(`ws://127.0.0.1:${server.address().port}/synthetic`);
      try {
        await once(client, "open");
        let received = once(client, "message");
        client.send("synthetic");
        assert.equal((await received)[0].data, "synthetic");
        received = once(client, "message");
        client.send(Buffer.from([1, 2, 3]));
        assert.deepEqual((await received)[0].data, Buffer.from([1, 2, 3]));
        const closed = once(client, "close");
        client.close();
        await closed;
      } finally {
        client.close();
        for (const socket of sockets) socket.destroy();
        await new Promise((done) => server.close(done));
      }
    }
  );

  test("modern WebSocket enforces maximum size after extension processing", { timeout: 5000 }, async () => {
    const driver = Driver.http(
      request({
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        "sec-websocket-extensions": "fixture-expand",
      }),
      { maxLength: 32 }
    );
    driver.addExtension({
      name: "fixture-expand",
      type: "permessage",
      rsv1: true,
      rsv2: false,
      rsv3: false,
      createServerSession: () => ({
        generateResponse: () => ({}),
        processIncomingMessage: (message, done) => done(null, { ...message, data: Buffer.alloc(33) }),
        processOutgoingMessage: (message, done) => done(null, message),
        close() {},
      }),
    });
    const errors = [];
    const messages = [];
    driver.on("error", (error) => errors.push(error.message));
    driver.on("message", (event) => messages.push(event.data));
    const outcome = new Promise((done) => {
      driver.once("close", (event) => done({ kind: "close", event }));
      driver.once("message", (event) => done({ kind: "message", event }));
    });
    driver.start();
    driver.io.write(Buffer.from([0xc1, 0x81, 0, 0, 0, 0, 0x61]));
    const result = await outcome;
    assert.equal(result.kind, "close");
    assert.equal(result.event.code, 1009);
    assert.deepEqual(messages, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /too large/);
  });
}
