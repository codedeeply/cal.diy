import { crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeRaster } from "./rasterContainer";

const latin1 = (text: string) => Buffer.from(text, "latin1");

function pngChunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "latin1");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function jpegSegment(marker: number, data: Buffer): Buffer {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

const create = (width = 8, height = 8) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } });
const pixels = (bytes: Buffer) => sharp(bytes).raw().toBuffer();

describe("raster container sanitizer", () => {
  let png: Buffer;
  let jpeg: Buffer;
  beforeAll(async () => {
    png = await create().png().toBuffer();
    jpeg = await create().jpeg().toBuffer();
  });
  const patchedHeader = (offset: number, ...values: number[]) => {
    const data = Buffer.from(png.subarray(16, 29));
    Buffer.from(values).copy(data, offset);
    return Buffer.concat([png.subarray(0, 8), pngChunk("IHDR", data), png.subarray(33)]);
  };

  it.each([
    ["RGBA PNG", () => create().png().toBuffer()],
    ["palette PNG", () => create().png({ palette: true }).toBuffer()],
    ["interlaced PNG", () => create().png({ progressive: true }).toBuffer()],
    ["JPEG", () => create().jpeg().toBuffer()],
    ["progressive JPEG", () => create(64, 64).jpeg({ progressive: true }).toBuffer()],
    ["CMYK JPEG", () => create().toColourspace("cmyk").jpeg().toBuffer()],
    ["lossy WebP with alpha", () => create().webp().toBuffer()],
    ["lossless WebP", () => create().webp({ lossless: true }).toBuffer()],
    ["opaque WebP", () => create().removeAlpha().webp().toBuffer()],
  ])("keeps the pixels of a normal %s", async (_name, make) => {
    const input = await make();
    const output = sanitizeRaster(input);
    expect(output).not.toBeNull();
    expect((await pixels(output?.bytes ?? Buffer.alloc(0))).equals(await pixels(input))).toBe(true);
  });

  it.each(["jpeg", "webp", "png"] as const)("removes ICC, EXIF and XMP from %s", async (format) => {
    const input = await create()
      .withIccProfile("srgb")
      .withExif({ IFD0: { Copyright: "someone" } })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
      .toFormat(format)
      .toBuffer();
    const before = await sharp(input).metadata();
    expect(before.icc && before.exif && before.xmp).toBeTruthy();
    const after = await sharp(sanitizeRaster(input)?.bytes).metadata();
    expect([after.icc, after.exif, after.xmp]).toEqual([undefined, undefined, undefined]);
  });

  it("drops data appended after the end of the image", () => {
    const junk = Buffer.alloc(1000, 65);
    expect(sanitizeRaster(Buffer.concat([png, junk]))?.bytes.length).toBeLessThanOrEqual(png.length);
    expect(sanitizeRaster(Buffer.concat([jpeg, junk]))?.bytes.length).toBeLessThanOrEqual(jpeg.length);
  });

  it.each([
    [
      "chunk length past the end",
      () => Buffer.concat([png.subarray(0, 33), Buffer.from([255, 255, 255, 255]), latin1("iTXtxxxxxxxx")]),
    ],
    ["missing IEND", () => png.subarray(0, png.length - 12)],
    ["wrong checksum", () => Buffer.concat([png.subarray(0, 29), Buffer.alloc(4), png.subarray(33)])],
    ["duplicate IHDR", () => Buffer.concat([png.subarray(0, 33), png.subarray(8)])],
    [
      "another chunk before IHDR",
      () => Buffer.concat([png.subarray(0, 8), pngChunk("tEXt"), png.subarray(8)]),
    ],
    ["no image data", () => Buffer.concat([png.subarray(0, 33), pngChunk("IEND")])],
    [
      "unknown critical chunk",
      () => Buffer.concat([png.subarray(0, 33), pngChunk("ABCD"), png.subarray(33)]),
    ],
    [
      "split image data",
      () => Buffer.concat([png.subarray(0, -12), pngChunk("tEXt"), pngChunk("IDAT"), pngChunk("IEND")]),
    ],
    [
      "oversized palette",
      () => Buffer.concat([png.subarray(0, 33), pngChunk("PLTE", Buffer.alloc(771)), png.subarray(33)]),
    ],
    ["zero width", () => patchedHeader(0, 0, 0, 0, 0)],
    ["width over the limit", () => patchedHeader(0, 0, 0, 16, 1)],
    ["too many pixels", () => patchedHeader(0, 0, 0, 16, 0, 0, 0, 16, 0)],
    ["invalid bit depth", () => patchedHeader(8, 3)],
    ["signature only", () => png.subarray(0, 8)],
  ])("rejects a PNG with %s", (_name, make) => {
    expect(sanitizeRaster(make())).toBeNull();
  });

  it("rejects malformed or excessive JPEG structure", async () => {
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
    const huge = Buffer.from(jpeg);
    huge.writeUInt16BE(5000, frame + 5);
    const gainMapTail = Buffer.concat([
      jpeg.subarray(0, 2),
      jpegSegment(0xe2, latin1("MPF\0")),
      jpeg.subarray(2),
    ]);
    expect(sanitizeRaster(gainMapTail)?.bytes.includes("MPF")).toBe(false);
    expect(sanitizeRaster(huge)).toBeNull();
    expect(sanitizeRaster(jpeg.subarray(0, jpeg.length - 2))).toBeNull();
    expect(sanitizeRaster(jpeg.subarray(0, scan + 3))).toBeNull();
    expect(sanitizeRaster(Buffer.concat([jpeg.subarray(0, 2), jpeg.subarray(scan)]))).toBeNull();
    const scans = Array.from({ length: 33 }, () => jpeg.subarray(scan, -2));
    expect(sanitizeRaster(Buffer.concat([jpeg.subarray(0, scan), ...scans, jpeg.subarray(-2)]))).toBeNull();
    expect(sanitizeRaster(Buffer.concat([jpeg.subarray(0, 2), Buffer.alloc(50, 255)]))).toBeNull();
  });

  it("rejects malformed WebP structure", async () => {
    const extended = await create().webp().toBuffer();
    expect(extended.toString("latin1", 12, 16)).toBe("VP8X");
    const wrongCanvas = Buffer.from(extended);
    wrongCanvas[24] = 200;
    const longChunk = Buffer.from(extended);
    longChunk.writeUInt32LE(0xffffffff, 16);
    const longFile = Buffer.from(extended);
    longFile.writeUInt32LE(extended.length, 4);
    for (const bytes of [
      wrongCanvas,
      longChunk,
      longFile,
      extended.subarray(0, 12),
      extended.subarray(0, 40),
    ])
      expect(sanitizeRaster(bytes)).toBeNull();
  });

  it("limits lossless WebP over 512x512 to 40 KiB of coded data but not lossy WebP", async () => {
    const noise = (size: number) =>
      sharp({
        create: { width: size, height: size, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 40 } },
      })
        .webp({ lossless: true })
        .toBuffer();
    expect(sanitizeRaster(await noise(512))).not.toBeNull();
    expect(sanitizeRaster(await noise(513))).toBeNull();
    expect(sanitizeRaster(await create(2048, 2048).webp({ lossless: true }).toBuffer())).not.toBeNull();
    expect(sanitizeRaster(await create(1024, 1024).removeAlpha().webp().toBuffer())).not.toBeNull();
  });

  it("walks a maximum-size hostile file quickly", () => {
    const tiny = Buffer.concat(Array.from({ length: 800_000 }, () => pngChunk("teXt")));
    const started = performance.now();
    expect(sanitizeRaster(Buffer.concat([png.subarray(0, 33), tiny]))).toBeNull();
    expect(sanitizeRaster(Buffer.concat([jpeg.subarray(0, 2), Buffer.alloc(10_000_000, 255)]))).toBeNull();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
