import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WEBAPP_URL } from "../constants";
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
    expect(await loadOgImage(input)).toMatch(/^data:image\/png;base64,/);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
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
    expect(await loadOgImage(input)).toBeNull();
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
    expect(await loadOgImage("https://avatars.example/disguised.png")).toBeNull();
  });
  it("also refuses an SVG content type when bytes look raster", async () => {
    mocks.request.mockImplementation(
      async () =>
        new Response(new Uint8Array(fixtures.png), {
          headers: { "content-type": "image/svg+xml" },
        })
    );
    expect(await loadOgImage("https://avatars.example/a")).toBeNull();
  });
  it.each(["png", "jpeg", "webp"])("still decodes a normal %s", async (format) => {
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(fixtures[format])));
    expect(await loadOgImage("https://avatars.example/a")).toMatch(/^data:image\/png;base64,/);
  });
  it("does not fall back to the network when a known bundled logo is missing", async () => {
    const file = join(root, "public/app-store/zoomvideo/icon.svg");
    renameSync(file, `${file}.missing`);
    try {
      expect(await loadOgImage("/app-store/zoomvideo/icon.svg")).toBeNull();
      expect(mocks.request).not.toHaveBeenCalled();
    } finally {
      renameSync(`${file}.missing`, file);
    }
  });
  it.each(["oversized", "animated"])("refuses raster %s before output decode", async (format) => {
    if (format === "animated") expect((await sharp(fixtures[format]).metadata()).pages).toBe(2);
    mocks.request.mockImplementation(async () => new Response(new Uint8Array(fixtures[format])));
    expect(await loadOgImage("https://avatars.example/a")).toBeNull();
  });
});
