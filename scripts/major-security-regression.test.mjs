import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";

const root = createRequire(resolve("package.json"));
const web = createRequire(resolve("apps/web/package.json"));
function via(parent, dependency) {
  try {
    return createRequire(parent.resolve(`${dependency}/package.json`));
  } catch (error) {
    if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    return createRequire(parent.resolve(dependency));
  }
}

test("SAML Jackson and TypeORM load with MongoDB 7; BSON and client construction work without a server", () => {
  const jackson = via(web, "@boxyhq/saml-jackson");
  assert.equal(jackson("mongodb/package.json").version, "7.8.0");
  assert.equal(root("./package.json").resolutions.mongodb, "7.8.0");
  const { BSON, MongoClient } = jackson("mongodb");
  const value = { name: "synthetic", count: 2 };
  assert.deepEqual(BSON.deserialize(BSON.serialize(value)), value);
  const client = new MongoClient("mongodb://127.0.0.1:27017", { serverSelectionTimeoutMS: 100 });
  assert.equal(client.options.serverSelectionTimeoutMS, 100);
  assert.ok(web("@boxyhq/saml-jackson"));
  assert.ok(jackson("typeorm").DataSource);
});

test("remark-mdx-frontmatter loads and transforms TOML metadata with TOML 5", async () => {
  const plugin = via(web, "remark-mdx-frontmatter");
  assert.equal(root("./package.json").resolutions.toml, "5.0.1");
  const toml = plugin("toml");
  assert.equal(toml.parse('title = "synthetic"').title, "synthetic");
  const { default: frontmatter } = await import(web.resolve("remark-mdx-frontmatter"));
  const tree = { type: "root", children: [{ type: "toml", value: 'title = "synthetic"' }] };
  frontmatter()(tree);
  assert.ok(tree.children.some((node) => node.type === "mdxjsEsm"));
});

test("GraphQL schema and codegen consumers load with utils 12 and execute a mapped schema", async () => {
  assert.equal(root("./package.json").resolutions["@graphql-tools/utils"], "12.0.2");
  const graphql = root("graphql");
  const { mapSchema } = root("@graphql-tools/utils");
  const schema = mapSchema(graphql.buildSchema("type Query { fixture: String }"), {});
  const result = await graphql.graphql({
    schema,
    source: "{ fixture }",
    rootValue: { fixture: "synthetic" },
  });
  assert.equal(result.data.fixture, "synthetic");
  assert.equal(result.errors, undefined);
  assert.ok(root("@graphql-codegen/cli").generate);
  assert.ok(root("@graphql-tools/schema").makeExecutableSchema);
});

test("jsdom and HAST consumers parse and serialize HTML with parse5 8", async () => {
  assert.equal(root("./package.json").resolutions.parse5, "8.1.1");
  const { JSDOM } = root("jsdom");
  const dom = new JSDOM("<main><p>synthetic &amp; safe</p></main>");
  assert.equal(dom.window.document.querySelector("p").textContent, "synthetic & safe");
  assert.match(dom.serialize(), /synthetic &amp; safe/);
  dom.window.close();
  const { fromHtml } = await import(root.resolve("hast-util-from-html"));
  const { raw } = await import(root.resolve("hast-util-raw"));
  assert.equal(fromHtml("<p>synthetic</p>", { fragment: true }).children[0].tagName, "p");
  const tree = raw({ type: "root", children: [{ type: "raw", value: "<p>synthetic</p>" }] });
  assert.equal(tree.children[0].tagName, "p");
});

test("mssql loads tedious 20 and constructs a connection pool without contacting a server", async () => {
  assert.equal(root("./package.json").resolutions.tedious, "20.4.1");
  const jackson = via(web, "@boxyhq/saml-jackson");
  const sql = jackson("mssql");
  const mssql = via(jackson, "mssql");
  assert.equal(mssql("tedious/package.json").version, "20.4.1");
  const { Connection, Request, TYPES } = mssql("tedious");
  const connection = new Connection({
    server: "127.0.0.1",
    authentication: { type: "default", options: { userName: "synthetic", password: "synthetic" } },
    options: { encrypt: true },
  });
  const request = new Request("SELECT @fixture", () => {});
  request.addParameter("fixture", TYPES.NVarChar, "synthetic");
  assert.equal(request.parameters[0].value, "synthetic");
  connection.close();
  const pool = new sql.ConnectionPool({ server: "127.0.0.1", options: { encrypt: true } });
  assert.equal(pool.connected, false);
  await pool.close();
});

test("Nodemailer 10 consumers compose MIME without delivering mail and retain email-provider loading", async () => {
  for (const workspace of ["apps/web", "packages/features/auth"]) {
    const consumer = createRequire(resolve(workspace, "package.json"));
    assert.equal(consumer("./package.json").dependencies.nodemailer, "10.6.11");
    assert.equal(consumer("nodemailer/package.json").version, "10.6.11");
    const transport = consumer("nodemailer").createTransport({ streamTransport: true, buffer: true });
    const result = await transport.sendMail({
      from: "Sender <sender@example.test>",
      to: "Receiver <receiver@example.test>",
      subject: "Synthetic mail fixture",
      text: "Synthetic body",
    });
    assert.deepEqual(result.envelope.to, ["receiver@example.test"]);
    assert.match(result.message.toString(), /Subject: Synthetic mail fixture/);
    assert.match(result.message.toString(), /Synthetic body/);
    assert.ok(consumer("next-auth/providers/email").default);
    transport.close();
  }
});

test("ToDesktop registers and removes events with nanoid 5 while direct app imports retain nanoid 3", () => {
  const core = via(web, "@todesktop/client-core");
  const util = via(core, "@todesktop/client-util");
  assert.equal(root("./package.json").resolutions["nanoid@^4.0.2"], "5.1.16");
  assert.equal(util("nanoid/package.json").version, "5.1.16");
  for (const workspace of ["apps/web", "packages/lib", "packages/features"]) {
    assert.equal(createRequire(resolve(workspace, "package.json"))("nanoid/package.json").version, "3.3.11");
  }
  const script = `
    import assert from "node:assert/strict";
    const calls = [];
    globalThis.window = { todesktop: {
      on: (...args) => calls.push(["on", ...args]),
      off: (...args) => calls.push(["off", ...args]),
    }};
    const util = await import(${JSON.stringify(core.resolve("@todesktop/client-util"))});
    const core = await import(${JSON.stringify(web.resolve("@todesktop/client-core"))});
    assert.equal(core.platform.todesktop.isDesktopApp(), true);
    for (const factory of [util.setupAddEventListener, util.typedSetupAddEventListener]) {
      const callback = () => {};
      const remove = await factory({ synthetic: "legacy-synthetic" })("synthetic", callback);
      const added = calls.at(-1);
      assert.equal(added[0], "on");
      assert.equal(added[1], "legacy-synthetic");
      assert.equal(added[2], callback);
      assert.match(added[3], /^[A-Za-z0-9_-]{21}$/);
      await remove();
      assert.deepEqual(calls.at(-1), ["off", "legacy-synthetic", callback, added[3]]);
    }
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
});
