import { EventEmitter } from "node:events";
import { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { Socket } from "node:net";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ default: { lookup: mocks.lookup } }));
vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  default: { ...(await importOriginal<typeof import("node:http")>()).default, request: mocks.request },
  request: mocks.request,
}));
vi.mock("node:https", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:https")>()),
  default: { ...(await importOriginal<typeof import("node:https")>()).default, request: mocks.request },
  request: mocks.request,
}));

describe("connection-pinned OG transport", () => {
  let png: Buffer;
  let statuses: number[];
  let redirect: string;
  let connections: unknown[];
  let oversized: boolean;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "white" } })
      .png()
      .toBuffer();
    statuses = [200];
    connections = [];
    oversized = false;
    redirect = "http://127.0.0.1/private";
    mocks.lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await mocks.lookup("avatars.example", { all: true });
        return new Response(new Uint8Array(png));
      })
    );
    mocks.request.mockImplementation(
      (url: URL, options: RequestOptions, respond: (res: IncomingMessage) => void) => {
        const req = new EventEmitter();
        return Object.assign(req, {
          destroy(error: Error) {
            req.emit("error", error);
          },
          end() {
            // Model the socket's DNS lookup. No alternative resolver is used by the fake socket.
            options.lookup?.(url.hostname.replace(/^\[|\]$/g, ""), { all: true }, (error, addresses) => {
              if (error) {
                req.emit("error", error);
                return;
              }
              connections.push(addresses);
              const res = new IncomingMessage(new Socket());
              res.statusCode = statuses.shift() ?? 200;
              res.headers = { location: redirect };
              respond(res);
              if (res.statusCode === 200) {
                res.push(oversized ? Buffer.alloc(10 * 1024 * 1024 + 1) : png);
                res.push(null);
              }
            });
          },
        });
      }
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("pins the public validation answer even if a second DNS answer would be private", async () => {
    mocks.lookup
      .mockResolvedValueOnce([{ address: "93.184.215.14", family: 4 }])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
    expect(mocks.lookup).toHaveBeenCalledOnce();
    expect(connections).toEqual([[{ address: "93.184.215.14", family: 4 }]]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each(["2606:4700:4700::1111", "::ffff:93.184.215.14"])("pins validated IPv6 %s", async (address) => {
    mocks.lookup.mockResolvedValue([{ address, family: 6 }]);
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
    expect(connections).toEqual([[{ address, family: 6 }]]);
  });

  it.each([
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "fc00::1",
  ])("rejects private IPv6 %s before connection", async (address) => {
    mocks.lookup.mockResolvedValue([{ address, family: 6 }]);
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects the entire answer set if any returned address is private", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "93.184.215.14", family: 4 },
      { address: "::1", family: 6 },
    ]);
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("preserves Host, SNI and native TLS hostname checks, not the pinned IP", async () => {
    expect((await loadOgImage("https://avatars.example:8443/a?token=test")).image).toMatch(
      /^data:image\/png;base64,/
    );
    const [url, options] = mocks.request.mock.calls[0] as [URL, RequestOptions];
    expect(url.href).toBe("https://avatars.example:8443/a?token=test");
    expect(options).toMatchObject({
      agent: false,
      servername: "avatars.example",
      rejectUnauthorized: true,
      headers: { Host: "avatars.example:8443" },
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.checkServerIdentity).toBe(checkServerIdentity);
    const certificate = { subjectaltname: "DNS:avatars.example" } as PeerCertificate;
    expect(options.checkServerIdentity?.("avatars.example", certificate)).toBeUndefined();
    expect(options.checkServerIdentity?.("different.example", certificate)).toBeInstanceOf(Error);
    expect(options.checkServerIdentity?.("93.184.215.14", certificate)).toBeInstanceOf(Error);
  });

  it("checks and pins every redirect hop with a new one-use connection", async () => {
    statuses = [302, 200];
    redirect = "https://cdn.example/a";
    mocks.lookup
      .mockResolvedValueOnce([{ address: "93.184.215.14", family: 4 }])
      .mockResolvedValueOnce([{ address: "2606:4700:4700::1111", family: 6 }]);
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
    expect(connections).toEqual([
      [{ address: "93.184.215.14", family: 4 }],
      [{ address: "2606:4700:4700::1111", family: 6 }],
    ]);
    expect(mocks.request.mock.calls.map(([, options]) => options.agent)).toEqual([false, false]);
  });

  it("does not connect to a private redirect destination", async () => {
    statuses = [302];
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("limits redirect chains and response bytes", async () => {
    statuses = [302, 302, 302, 302, 302, 302];
    redirect = "/again";
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(mocks.request).toHaveBeenCalledTimes(6);
    statuses = [200];
    oversized = true;
    expect(await loadOgImage("https://avatars.example/a")).toEqual({ image: null, outcome: "refused" });
  });
});
