import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requestPinnedImage } from "./pinnedHttp";

describe("pinned transport native TLS handshake", () => {
  const nativeRequest = https.request;
  let directory: string;
  let server: https.Server;
  let port: number;
  let receivedHost: string | undefined;
  let receivedSni: string | false | undefined;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "og-image-tls-"));
    const keyPath = join(directory, "test-key.pem");
    const certPath = join(directory, "test-cert.pem");
    // Generate a disposable local CA/certificate; no test key is committed or uploaded.
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-subj",
        "/CN=avatars.example",
        "-addext",
        "subjectAltName=DNS:avatars.example",
        "-days",
        "1",
      ],
      { stdio: "ignore" }
    );
    const cert = readFileSync(certPath);
    server = https.createServer({ key: readFileSync(keyPath), cert }, (req, res) => {
      receivedHost = req.headers.host;
      receivedSni = (req.socket as TLSSocket).servername;
      res.end("image-bytes");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local TLS port");
    port = address.port;
    // Trust only this test certificate; production's rejectUnauthorized and identity checks stay enabled.
    vi.spyOn(https, "request").mockImplementation((url, options, callback) =>
      nativeRequest(url, { ...options, ca: cert }, callback)
    );
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("connects to a pinned IP while validating the original hostname and preserving Host/SNI", async () => {
    const response = await requestPinnedImage(new URL(`https://avatars.example:${port}/avatar`), [
      { address: "127.0.0.1", family: 4 },
    ]);
    expect(await response.text()).toBe("image-bytes");
    expect(receivedHost).toBe(`avatars.example:${port}`);
    expect(receivedSni).toBe("avatars.example");
  });

  it("rejects a validly signed certificate for a different original hostname", async () => {
    await expect(
      requestPinnedImage(new URL(`https://wrong.example:${port}/avatar`), [
        { address: "127.0.0.1", family: 4 },
      ])
    ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
  });
});
