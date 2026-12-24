import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CAL_URL, WEBAPP_URL } from "../constants";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ default: { lookup: mocks.lookup } }));
vi.mock("./pinnedHttp", () => ({ requestPinnedImage: mocks.request }));

describe("bounded OG raster decode and trusted bundled logos", () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>';
  let root: string;
  let fixtures: Record<string, Buffer>;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "og-bundled-assets-"));
    mkdirSync(join(root, "public/app-store/zoomvideo"), { recursive: true });
    copyFileSync(
      resolve("packages/app-store/zoomvideo/static/icon.svg"),
      join(root, "public/app-store/zoomvideo/icon.svg")
    );
    copyFileSync(resolve("apps/web/public/avatar.svg"), join(root, "public/avatar.svg"));
    const tiny = { create: { width: 2, height: 2, channels: 4 as const, background: "white" } };
    fixtures = {
      png: await sharp(tiny).png().toBuffer(),
      jpeg: await sharp(tiny).jpeg().toBuffer(),
      webp: await sharp(tiny).webp().toBuffer(),
      // A flat 2050x2050 image is just over the 4-Mpixel cap; raw pixels are bounded to ~17 MB.
      oversized: await sharp({ create: { width: 2050, height: 2050, channels: 4, background: "white" } })
        .png()
        .toBuffer(),
      animated: await sharp(
        Buffer.from([
          ...Array.from({ length: 4 }, () => [255, 0, 0, 255]).flat(),
          ...Array.from({ length: 4 }, () => [0, 0, 255, 255]).flat(),
        ]),
        {
          raw: { width: 2, height: 4, channels: 4, pageHeight: 2 },
        }
      )
        .webp({ loop: 0 })
        .toBuffer(),
    };
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(process, "cwd").mockReturnValue(root); // Standalone server's apps/web directory.
    mocks.lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(fixtures.png)));
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each([
    "/app-store/zoomvideo/icon.svg",
    "/api/app-store/zoomvideo/icon.svg",
  ])("renders the real bundled SVG locally: %s", async (input) => {
    expect((await loadOgImage(input)).image).toMatch(/^data:image\/png;base64,/);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it.each([
    "/avatar.svg",
    `${CAL_URL}/avatar.svg`,
    `${WEBAPP_URL}/avatar.svg`,
  ])("renders the default avatar from local disk: %s", async (input) => {
    const output = (await loadOgImage(input)).image;
    expect(output).toMatch(/^data:image\/png;base64,/);
    const { data, info } = await sharp(Buffer.from(output?.split(",")[1] ?? "", "base64"))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([512, 512]);
    const center = (256 * 512 + 256) * info.channels;
    expect([...data.subarray(center, center + 4)]).toEqual([0x1f, 0x29, 0x37, 255]);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it("uses the local default avatar when the avatar route redirects to it", async () => {
    mocks.request.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: `${WEBAPP_URL}/avatar.svg` } })
    );
    expect((await loadOgImage("https://cal.example/api/avatar/missing.png")).image).toMatch(
      /^data:image\/png/
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it.each([
    "https://attacker.example/avatar.svg",
    "//attacker.example/avatar.svg",
    `${WEBAPP_URL}/avatar.svg?x=1`,
    `${WEBAPP_URL}/avatar.svg#x`,
    `${WEBAPP_URL}//avatar.svg`,
    "/x/../avatar.svg",
    "/%61vatar.svg",
    "/avatar.SVG",
    "avatar.svg",
    "/avatar.svg/",
  ])("does not treat %s as the default avatar", async (input) => {
    mocks.request.mockImplementation(async () => new Response(svg));
    expect((await loadOgImage(input)).image).toBeNull();
  });
  it("does not treat another host's avatar.svg redirect as the default avatar", async () => {
    mocks.request.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: "/avatar.svg" } })
    );
    expect((await loadOgImage("https://attacker.example/a.png")).image).toBeNull();
  });
  it("does not fall back to the network when the default avatar is missing", async () => {
    const file = join(root, "public/avatar.svg");
    renameSync(file, `${file}.missing`);
    try {
      expect((await loadOgImage("/avatar.svg")).image).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
    } finally {
      renameSync(`${file}.missing`, file);
    }
  });
  it.each([
    [1600, 800, 512, 256],
    [300, 1200, 128, 512],
    [40, 30, 40, 30],
  ])("fits a %ix%i photo into %ix%i without enlarging it", async (width, height, outWidth, outHeight) => {
    const photo = await sharp({ create: { width, height, channels: 3, background: "teal" } })
      .jpeg()
      .toBuffer();
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(photo)));
    const output = (await loadOgImage("https://avatars.example/a")).image;
    const metadata = await sharp(Buffer.from(output?.split(",")[1] ?? "", "base64")).metadata();
    expect([metadata.width, metadata.height]).toEqual([outWidth, outHeight]);
  });
  it("keeps a detailed photo small after re-encoding", async () => {
    // Noise is the worst case for PNG output; a fixed-seed generator keeps the fixture reproducible.
    const pixels = Buffer.alloc(1600 * 1600 * 3);
    for (let i = 0, seed = 1; i < pixels.length; i++) {
      seed = (seed * 48271) % 2147483647;
      pixels[i] = seed;
    }
    const photo = await sharp(pixels, { raw: { width: 1600, height: 1600, channels: 3 } })
      .jpeg()
      .toBuffer();
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(photo)));
    const output = (await loadOgImage("https://avatars.example/a")).image;
    expect(output).not.toBeNull();
    expect(output?.length).toBeLessThan(1.5 * 1024 * 1024);
  });
  it.each([
    "https://attacker.example/app-store/zoomvideo/icon.svg",
    `${WEBAPP_URL}/app-store/zoomvideo/icon.svg`,
    "/app-store/zoomvideo/../zoomvideo/icon.svg",
    "/app-store/%7Aoomvideo/icon.svg",
    "/app-store/zoomvideo/%2e%2e/zoomvideo/icon.svg",
    "/app-store/zoomvideo%2ficon.svg",
    "/app-store/zoomvideo/%252e%252e/icon.svg",
    "/app-store/zoomvideo/icon.svg?different=1",
    "/app-store/zoomvideo/icon.svg#fragment",
    "//attacker.example/app-store/zoomvideo/icon.svg",
  ])("does not confer asset trust on lookalike input %s", async (input) => {
    mocks.request.mockImplementation(
      async () => new Response(svg, { headers: { "content-type": "image/png" } })
    );
    expect((await loadOgImage(input)).image).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it.each([
    Buffer.from(svg),
    Buffer.from(` \n<!-- comment -->${svg}`),
    Buffer.from(`\uFEFF<?xml version="1.0"?>${svg}`),
    Buffer.from(`<?xml version="1.0" encoding="UTF-16"?>${svg}`, "utf16le"),
    Buffer.from(`<?xml version="1.0"?>${svg}`, "utf16le").swap16(),
    gzipSync(Buffer.from(svg)),
  ])("refuses remote/disguised SVG content without rendering it", async (bytes) => {
    mocks.request.mockImplementation(
      async () =>
        new Response(new Uint8Array(bytes), {
          headers: { "content-type": "image/png" },
        })
    );
    expect((await loadOgImage("https://avatars.example/disguised.png")).image).toBeNull();
  });
  it("also refuses an SVG content type when bytes look raster", async () => {
    mocks.request.mockImplementation(
      async () =>
        new Response(new Uint8Array(fixtures.png), {
          headers: { "content-type": "image/svg+xml" },
        })
    );
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
  });
  it.each(["png", "jpeg", "webp"])("still decodes a normal %s", async (format) => {
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(fixtures[format])));
    expect((await loadOgImage("https://avatars.example/a")).image).toMatch(/^data:image\/png;base64,/);
  });
  it("keeps the transparency of an ordinary cut-out WebP larger than 512x512", async () => {
    const photo = await sharp({
      create: { width: 1600, height: 1600, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 20 } },
    })
      .joinChannel(
        await sharp(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><circle cx="800" cy="800" r="700" fill="#fff"/></svg>'
          )
        )
          .extractChannel("alpha")
          .toBuffer()
      )
      .webp()
      .toBuffer();
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(photo)));
    const { image } = await loadOgImage("https://avatars.example/a");
    const { data, info } = await sharp(Buffer.from(image?.split(",")[1] ?? "", "base64"))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([512, 512, 4]);
    expect([data[3], data[(256 * 512 + 256) * 4 + 3]]).toEqual([0, 255]);
  });
  it("does not fall back to the network when a known bundled logo is missing", async () => {
    const file = join(root, "public/app-store/zoomvideo/icon.svg");
    renameSync(file, `${file}.missing`);
    try {
      expect((await loadOgImage("/app-store/zoomvideo/icon.svg")).image).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
    } finally {
      renameSync(`${file}.missing`, file);
    }
  });
  it.each(["oversized", "animated"])("refuses raster %s before output decode", async (format) => {
    if (format === "animated") expect((await sharp(fixtures[format]).metadata()).pages).toBe(2);
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(fixtures[format])));
    expect((await loadOgImage("https://avatars.example/a")).image).toBeNull();
  });
});
