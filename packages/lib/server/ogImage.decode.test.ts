import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CAL_URL, WEBAPP_URL } from "../constants";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({ findAvatar: vi.fn() }));
vi.mock("@calcom/prisma", () => ({ prisma: { avatar: { findUnique: mocks.findAvatar } } }));

const STORED = "/api/avatar/0b8f3a52-6f0e-4c56-9d0c-0a6a4c1f2e11.png";

function store(bytes: Buffer, type = "png"): void {
  mocks.findAvatar.mockResolvedValue({ data: `data:image/${type};base64,${bytes.toString("base64")}` });
}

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
    store(fixtures.png);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each([
    "/app-store/zoomvideo/icon.svg",
    "/api/app-store/zoomvideo/icon.svg",
  ])("renders the real bundled SVG locally: %s", async (input) => {
    expect((await loadOgImage(input)).image).toMatch(/^data:image\/png;base64,/);
    expect(mocks.findAvatar).not.toHaveBeenCalled();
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
    expect(mocks.findAvatar).not.toHaveBeenCalled();
  });
  it("uses the local default avatar when the stored photo no longer exists", async () => {
    mocks.findAvatar.mockResolvedValue(null);
    const { image } = await loadOgImage(STORED);
    expect(image).toMatch(/^data:image\/png/);
    expect(image).toBe((await loadOgImage("/avatar.svg")).image);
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
    expect((await loadOgImage(input)).image).toBeNull();
  });
  it("draws nothing when the default avatar is missing", async () => {
    const file = join(root, "public/avatar.svg");
    renameSync(file, `${file}.missing`);
    try {
      expect((await loadOgImage("/avatar.svg")).image).toBeNull();
      expect(mocks.findAvatar).not.toHaveBeenCalled();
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
    store(photo);
    const output = (await loadOgImage(STORED)).image;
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
    store(photo);
    const output = (await loadOgImage(STORED)).image;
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
    expect((await loadOgImage(input)).image).toBeNull();
    expect(mocks.findAvatar).not.toHaveBeenCalled();
  });

  it.each([
    Buffer.from(svg),
    Buffer.from(` \n<!-- comment -->${svg}`),
    Buffer.from(`\uFEFF<?xml version="1.0"?>${svg}`),
    Buffer.from(`<?xml version="1.0" encoding="UTF-16"?>${svg}`, "utf16le"),
    Buffer.from(`<?xml version="1.0"?>${svg}`, "utf16le").swap16(),
    gzipSync(Buffer.from(svg)),
  ])("refuses stored or disguised SVG content without rendering it", async (bytes) => {
    for (const type of ["png", "svg+xml"]) {
      store(bytes, type);
      expect(await loadOgImage(STORED)).toEqual({ image: null, outcome: "refused" });
    }
  });
  it.each(["png", "jpeg", "webp"])("still decodes a normal %s", async (format) => {
    store(fixtures[format], format);
    expect((await loadOgImage(STORED)).image).toMatch(/^data:image\/png;base64,/);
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
    store(photo);
    const { image } = await loadOgImage(STORED);
    const { data, info } = await sharp(Buffer.from(image?.split(",")[1] ?? "", "base64"))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([512, 512, 4]);
    expect([data[3], data[(256 * 512 + 256) * 4 + 3]]).toEqual([0, 255]);
  });
  it("draws nothing when a known bundled logo is missing", async () => {
    const file = join(root, "public/app-store/zoomvideo/icon.svg");
    renameSync(file, `${file}.missing`);
    try {
      expect((await loadOgImage("/app-store/zoomvideo/icon.svg")).image).toBeNull();
      expect(mocks.findAvatar).not.toHaveBeenCalled();
    } finally {
      renameSync(`${file}.missing`, file);
    }
  });
  it.each(["oversized", "animated"])("refuses raster %s before output decode", async (format) => {
    if (format === "animated") expect((await sharp(fixtures[format]).metadata()).pages).toBe(2);
    store(fixtures[format]);
    expect((await loadOgImage(STORED)).image).toBeNull();
  });
});
