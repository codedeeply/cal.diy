import { spawn } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { sanitizeRaster } from "./rasterContainer";

const MB = 1024 * 1024;
const latin1 = (text: string) => Buffer.from(text, "latin1");

type ChildResult = { decoded: boolean; beforeKb: number; peakKb: number };

/** The child kills itself at 900 MB and is killed after 20 seconds, so a regression cannot exhaust the machine. */
function decodeInChild(bytes: Buffer): Promise<ChildResult> {
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      [
        "--no-warnings",
        resolve("packages/lib/server/__fixtures__/decodeChild.mjs"),
        pathToFileURL(resolve("packages/lib/server/boundedImage.ts")).href,
        "900",
      ],
      { timeout: 20_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH }, stdio: "pipe" }
    );
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.on("error", fail);
    child.stdin.on("error", () => undefined);
    child.on("close", (code, signal) => {
      if (code === 0) done(JSON.parse(Buffer.concat(output).toString()));
      else fail(new Error(`Decoder child ended with ${signal ?? code}`));
    });
    child.stdin.end(bytes);
  });
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "latin1");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function riffChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(8 + data.length + (data.length % 2));
  chunk.write(type, 0, "latin1");
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  return chunk;
}

function webp(...chunks: Buffer[]): Buffer {
  return riffChunk("RIFF", Buffer.concat([latin1("WEBP"), ...chunks]));
}

/** A valid lossless bitstream in which every tile (by default 4x4 pixels) declares its own prefix-code group. */
function manyGroupsBitstream(size: number, tileBits = 2): Buffer {
  const bytes: number[] = [];
  let current = 0;
  let used = 0;
  const write = (value: number, count: number) => {
    for (let i = 0; i < count; i++) {
      current |= ((value >> i) & 1) << used;
      if (++used === 8) {
        bytes.push(current);
        current = 0;
        used = 0;
      }
    }
  };
  const singleSymbol = () => write(1, 4);
  // 256 literals of eight bits each, followed by zero lengths where the alphabet is larger.
  const literals = (hasLengthCodes: boolean) => {
    write(0, 1);
    write(8, 4);
    for (const symbol of [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8])
      write(symbol === 8 || symbol === 18 ? 1 : 0, 3);
    write(0, 1);
    write(0, 256);
    if (hasLengthCodes) {
      write(1, 1);
      write(13, 7);
    }
  };
  const literal = (value: number) => {
    for (let bit = 7; bit >= 0; bit--) write((value >> bit) & 1, 1);
  };
  write(0x2f, 8);
  write(size - 1, 14);
  write(size - 1, 14);
  write(0, 4); // no alpha hint, version 0
  write(0, 2); // no transform, no color cache
  write(1, 1); // per-block prefix codes
  write(tileBits - 2, 3);
  write(0, 1);
  literals(true);
  literals(false);
  for (let i = 0; i < 3; i++) singleSymbol();
  const groups = (size >> tileBits) ** 2;
  for (let i = 0; i < groups; i++) {
    literal(i & 255);
    literal(i >> 8);
  }
  for (let i = 0; i < groups * 5; i++) singleSymbol();
  write(0, 512);
  return Buffer.from(bytes);
}

const manyGroupsWebp = (size: number) => webp(riffChunk("VP8L", manyGroupsBitstream(size)));

/** The same coding inside the alpha plane of an ordinary lossy image. */
async function manyGroupsAlphaWebp(size: number, tileBits: number): Promise<Buffer> {
  const photo = await sharp({ create: { width: size, height: size, channels: 3, background: "teal" } })
    .webp()
    .toBuffer();
  const header = Buffer.alloc(10);
  header[0] = 0x10;
  header.writeUIntLE(size - 1, 4, 3);
  header.writeUIntLE(size - 1, 7, 3);
  // Alpha data starts with its method and leaves out the five-byte lossless header.
  const alpha = Buffer.concat([Buffer.from([1]), manyGroupsBitstream(size, tileBits).subarray(5)]);
  return webp(riffChunk("VP8X", header), riffChunk("ALPH", alpha), photo.subarray(12));
}

describe("decoder memory", () => {
  let png: Buffer;
  let baselineKb: number;
  const withChunks = (...chunks: Buffer[]) =>
    Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)]);
  const expectSmallPeak = (result: ChildResult) => {
    console.info(JSON.stringify(result));
    expect(result.peakKb - baselineKb).toBeLessThan(150 * 1024);
  };

  beforeAll(async () => {
    png = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } })
      .png()
      .toBuffer();
    const baseline = await decodeInChild(png);
    expect(baseline.decoded).toBe(true);
    baselineKb = baseline.peakKb;
  });

  // libpng limits one chunk to 8 MB, so the amplification comes from repeating it: 60 KB becomes over 400 MB.
  it.each([
    ["iTXt", "k\x00\x01\x00\x00\x00"],
    ["zTXt", "k\x00\x00"],
  ])("does not expand compressed %s text", async (type, header) => {
    const text = deflateSync(Buffer.alloc(7 * MB, 65), { level: 9 });
    const chunk = pngChunk(type, Buffer.concat([latin1(header), text]));
    const bomb = withChunks(...Array.from({ length: 60 }, () => chunk));
    expect(bomb.length).toBeLessThan(0.5 * MB);
    const result = await decodeInChild(bomb);
    expect(result.decoded).toBe(true);
    expectSmallPeak(result);
  });

  it("refuses lossless WebP whose code tables would need hundreds of megabytes", async () => {
    const bomb = manyGroupsWebp(1024);
    expect(bomb.length).toBeLessThan(0.3 * MB);
    const result = await decodeInChild(bomb);
    expect(result.decoded).toBe(false);
    expectSmallPeak(result);
  });

  it("keeps the largest allowed lossless WebP small", async () => {
    const result = await decodeInChild(manyGroupsWebp(512));
    expect(result.decoded).toBe(true);
    expectSmallPeak(result);
  });

  it("bounds the code tables of a large alpha plane by its size in bytes", async () => {
    // 8,100 groups in 37 KB, near the most that fit in 40 KiB together with the map that uses them.
    const allowed = await manyGroupsAlphaWebp(1440, 4);
    expect(sanitizeRaster(allowed)).not.toBeNull();
    const result = await decodeInChild(allowed);
    expect(result.decoded).toBe(true);
    expectSmallPeak(result);
    expect(sanitizeRaster(await manyGroupsAlphaWebp(1024, 2))).toBeNull();
  });

  it("removes PNG metadata before the native decoder", () => {
    const profile = deflateSync(Buffer.alloc(MB, 65));
    const dirty = withChunks(
      pngChunk("iCCP", Buffer.concat([latin1("k\x00\x00"), profile])),
      pngChunk("eXIf", Buffer.alloc(1000, 65)),
      pngChunk("tEXt", latin1("k\x00value"))
    );
    const clean = sanitizeRaster(dirty)?.bytes.toString("latin1") ?? "";
    expect(clean).toContain("IDAT");
    for (const type of ["iCCP", "eXIf", "tEXt"]) expect(clean).not.toContain(type);
  });
});
