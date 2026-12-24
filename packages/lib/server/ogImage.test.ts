import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
  origin: "https://cal.example",
}));
vi.mock("node:dns/promises", () => ({ default: { lookup: mocks.lookup } }));
vi.mock("./pinnedHttp", () => ({ requestPinnedImage: mocks.request }));
vi.mock("../constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../constants")>()),
  get WEBAPP_URL() {
    return mocks.origin;
  },
}));

const refused = { image: null, outcome: "refused" };
const unavailable = { image: null, outcome: "unavailable" };

describe("OG remote image boundary", () => {
  const fetchMock = mocks.request;
  let png: Buffer;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    mocks.origin = "https://cal.example";
    mocks.lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
    png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "white" } })
      .png()
      .toBuffer();
    fetchMock.mockImplementation(async () => new Response(new Uint8Array(png)));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("Unpinned fetch must not be used");
      })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["dns", "redirects", "body"])("shares one overall network deadline across %s", async (stage) => {
    vi.useFakeTimers();
    let endLookup = () => {};
    if (stage === "dns") {
      mocks.lookup.mockImplementation(
        () => new Promise((_, reject) => (endLookup = () => reject(new Error("DNS timeout"))))
      );
    } else if (stage === "redirects") {
      fetchMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve(new Response(null, { status: 302, headers: { location: "/next" } })),
              2_000
            );
          })
      );
    } else {
      fetchMock.mockResolvedValue(new Response(new ReadableStream({ start() {} })));
    }
    let finished = false;
    const result = loadOgImage("https://avatars.example/a").then((value) => {
      finished = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(5_001);
    expect(finished).toBe(true);
    expect(await result).toEqual(unavailable);
    endLookup();
    vi.clearAllTimers();
  });

  it("runs one lookup at a time and keeps its slot until the lookup itself ends", async () => {
    vi.useFakeTimers();
    const end: (() => void)[] = [];
    mocks.lookup.mockImplementation(
      () => new Promise((resolve) => end.push(() => resolve([{ address: "93.184.215.14", family: 4 }])))
    );
    const load = (name: string) => loadOgImage(`https://${name}.example/a`);
    const stalled = Array.from({ length: 33 }, (_, i) => load(`slow${i}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    // One runs and 32 wait, so the next is answered at once.
    expect(await load("excess")).toEqual(unavailable);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(await Promise.all(stalled)).toEqual(stalled.map(() => unavailable));

    // Everyone has stopped waiting, but the first lookup still occupies its thread.
    const next = load("next");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    // An address needs no lookup and is not held up.
    expect((await loadOgImage("https://93.184.215.14/a")).outcome).toBe("complete");
    end[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.lookup.mock.calls.map(([hostname]) => hostname)).toEqual(["slow0.example", "next.example"]);
    end[1]();
    expect((await next).outcome).toBe("complete");
    expect(fetchMock.mock.calls.map(([url]) => url.hostname)).toEqual(["93.184.215.14", "next.example"]);
  });

  it("does not start a queued lookup after its request ran out of time", async () => {
    vi.useFakeTimers();
    const end: (() => void)[] = [];
    mocks.lookup.mockImplementation(
      () => new Promise((resolve) => end.push(() => resolve([{ address: "93.184.215.14", family: 4 }])))
    );
    fetchMock.mockImplementationOnce(
      async () => new Response(null, { status: 302, headers: { location: "https://second.example/a" } })
    );
    // Four of this request's five seconds pass before its second lookup has to queue behind another one.
    const redirected = loadOgImage("https://first.example/a");
    await vi.advanceTimersByTimeAsync(4_000);
    const other = loadOgImage("https://other.example/a");
    end[0]();
    await vi.advanceTimersByTimeAsync(1_001);
    expect(await redirected).toEqual(unavailable);
    end[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect((await other).outcome).toBe("complete");
    expect(mocks.lookup.mock.calls.map(([hostname]) => hostname)).toEqual(["first.example", "other.example"]);
  });

  it.each([
    "https://avatars.example/avatar.png",
    "http://avatars.example/a.png",
    "/api/avatar/id.png",
  ])("keeps valid public and relative images: %s", async (url) => {
    expect((await loadOgImage(url)).image).toMatch(/^data:image\/png;base64,/);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL(url, mocks.origin),
      [{ address: "93.184.215.14", family: 4 }],
      expect.any(AbortSignal)
    );
  });

  it.each([
    "file:///etc/passwd",
    "data:image/png;base64,abcd",
    "javascript:alert(1)",
    "https://user:password@example.com/a",
    "http://127.0.0.1/a",
    "http://2130706433/a",
    "http://[::1]/a",
    "http://[::ffff:127.0.0.1]/a",
    "http://10.0.0.1/a",
    "http://172.16.1.1/a",
    "http://192.168.0.1/a",
    "http://169.254.169.254/latest",
    "http://[fe80::1]/a",
    "http://metadata.google.internal/a",
    "http://localhost/a",
  ])("rejects disallowed URLs before fetch: %s", async (url) => {
    expect(await loadOgImage(url)).toEqual(refused);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed on mixed/private DNS and on resolution failure", async () => {
    mocks.lookup.mockResolvedValue([{ address: "93.184.215.14" }, { address: "10.0.0.1" }]);
    expect(await loadOgImage("https://avatars.example/a")).toEqual(refused);
    mocks.lookup.mockRejectedValue(new Error("DNS failure"));
    expect(await loadOgImage("https://avatars.example/a")).toEqual(unavailable);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not resolve again at connection after a public validation answer", async () => {
    mocks.lookup
      .mockResolvedValueOnce([{ address: "93.184.215.14", family: 4 }])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    // Model the old fetch transport's second lookup without contacting any private service.
    vi.stubGlobal("fetch", async () => {
      await mocks.lookup("avatars.example", { all: true });
      return new Response(new Uint8Array(png));
    });
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
    expect(mocks.lookup).toHaveBeenCalledOnce();
  });

  it("rechecks redirect destinations and never fetches a private hop", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest" },
      })
    );
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("preserves public avatar redirects with each hostname rechecked", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example/avatar.png" },
      })
    );
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
    expect(mocks.lookup.mock.calls.map(([hostname]) => hostname)).toEqual(["avatars.example", "cdn.example"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the configured local development origin but not public redirects into it", async () => {
    mocks.origin = "http://localhost:3000";
    vi.stubEnv("NODE_ENV", "development");
    mocks.lookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    expect((await loadOgImage("/api/avatar/id.png")).image).toMatch(/^data:image\/png;base64,/);
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://localhost:3000/private" },
      })
    );
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("treats missing, invalid, unreachable or nonimage content as no image", async () => {
    expect(await loadOgImage(null)).toEqual({ image: null, outcome: "complete" });
    expect(await loadOgImage("http://[")).toEqual(refused);
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect(await loadOgImage("https://avatars.example/a")).toEqual(unavailable);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await loadOgImage("https://avatars.example/a")).toEqual(unavailable);
    fetchMock.mockResolvedValueOnce(new Response("<html>not an image</html>"));
    expect(await loadOgImage("https://avatars.example/a")).toEqual(refused);
  });

  it("refuses network SVG even when an unknown path looks like an app logo", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>'
      )
    );
    expect((await loadOgImage("/app-store/icon.svg")).image).toBeNull();
  });
});
