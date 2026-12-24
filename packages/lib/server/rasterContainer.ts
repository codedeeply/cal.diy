import { crc32 } from "node:zlib";

const MAX_PIXELS = 4 * 1024 * 1024;
const MAX_DIMENSION = 4096;
/** libvips itself stops at 100; ordinary progressive encoders emit around ten. */
const MAX_JPEG_SCANS = 32;
/**
 * Lossless WebP may declare one prefix-code group per 4x4 block, and libwebp builds roughly 6 KB of tables for
 * each, so a 300 KB file could use hundreds of MB. A group holds five codes of at least four bits, or 2.5 bytes.
 * Limiting either the blocks (512x512 pixels) or the coded bytes therefore limits the groups to the same number.
 */
const MAX_LOSSLESS_WEBP_GROUPS = 128 * 128;
const MAX_LOSSLESS_WEBP_BYTES = MAX_LOSSLESS_WEBP_GROUPS * 2.5;

export type RasterFormat = "png" | "jpeg" | "webp";
export type RasterImage = { format: RasterFormat; bytes: Buffer };

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Color type -> bit depths allowed by the PNG specification. */
const PNG_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

function allowedSize(width: number, height: number): boolean {
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_DIMENSION &&
    height <= MAX_DIMENSION &&
    width * height <= MAX_PIXELS
  );
}

/** Keeps only the chunks needed for pixels: text, ICC, EXIF and unknown ancillary data is never decompressed. */
function sanitizePng(input: Buffer): Buffer | null {
  const output = Buffer.allocUnsafe(input.length);
  let written = input.copy(output, 0, 0, 8);
  let offset = 8;
  let colorType = -1;
  let seenPalette = false;
  let seenTransparency = false;
  let imageData: "before" | "inside" | "after" = "before";

  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > input.length) return null;
    const type = input.toString("latin1", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if (crc32(input.subarray(offset + 4, end - 4)) !== input.readUInt32BE(end - 4)) return null;
    const data = offset + 8;
    const isFirst = offset === 8;
    if (isFirst !== (type === "IHDR")) return null;
    if (type !== "IDAT" && imageData === "inside") imageData = "after";

    let keep = true;
    switch (type) {
      case "IHDR":
        colorType = input[data + 9];
        if (
          length !== 13 ||
          !allowedSize(input.readUInt32BE(data), input.readUInt32BE(data + 4)) ||
          !PNG_DEPTHS[colorType]?.includes(input[data + 8]) ||
          input[data + 10] !== 0 ||
          input[data + 11] !== 0 ||
          input[data + 12] > 1
        )
          return null;
        break;
      case "PLTE":
        if (seenPalette || seenTransparency || imageData !== "before" || length === 0) return null;
        if (length > 768 || length % 3 !== 0 || colorType === 0 || colorType === 4) return null;
        seenPalette = true;
        break;
      case "tRNS":
        if (seenTransparency || imageData !== "before" || length === 0 || length > 256) return null;
        if (colorType === 3 && !seenPalette) return null;
        seenTransparency = true;
        break;
      case "IDAT":
        if (imageData === "after" || (colorType === 3 && !seenPalette)) return null;
        imageData = "inside";
        break;
      case "IEND":
        if (length !== 0 || imageData === "before") return null;
        break;
      default:
        // An uppercase first letter marks a critical chunk, which a decoder must not skip.
        if (type[0] < "a") return null;
        keep = false;
    }
    if (keep) written += input.copy(output, written, offset, end);
    // Bytes after IEND are not part of the image and are left behind.
    if (type === "IEND") return output.subarray(0, written);
    offset = end;
  }
  return null;
}

/** Drops every APPn/COM segment except the two small ones that define the color transform. */
function sanitizeJpeg(input: Buffer): Buffer | null {
  const output = Buffer.allocUnsafe(input.length);
  let written = input.copy(output, 0, 0, 2);
  let offset = 2;
  let seenFrame = false;
  let scans = 0;

  while (offset + 2 <= input.length) {
    if (input[offset] !== 0xff) return null;
    // Any number of 0xff fill bytes may precede a marker.
    while (input[offset + 1] === 0xff) offset++;
    const marker = input[offset + 1];
    if (marker === undefined) return null;
    if (marker === 0xd9) {
      if (scans === 0) return null;
      // Appended data, such as an HDR gain map with its own dimensions, is left behind.
      written += input.copy(output, written, offset, offset + 2);
      return output.subarray(0, written);
    }
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    if (offset + 4 > input.length) return null;
    const length = input.readUInt16BE(offset + 2);
    let end = offset + 2 + length;
    if (length < 2 || end > input.length) return null;
    const data = offset + 4;

    let keep = true;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc && marker !== 0xc8) {
      // Baseline, extended and progressive Huffman frames only.
      if (marker > 0xc2 || seenFrame || length < 11 || input[data] !== 8) return null;
      const components = input[data + 5];
      if (![1, 3, 4].includes(components) || length !== 8 + components * 3) return null;
      if (!allowedSize(input.readUInt16BE(data + 3), input.readUInt16BE(data + 1))) return null;
      seenFrame = true;
    } else if (marker === 0xda) {
      if (!seenFrame || ++scans > MAX_JPEG_SCANS) return null;
      // Entropy-coded data ends at the first marker that is neither a stuffed zero nor a restart.
      while (end < input.length) {
        const next = input[end + 1];
        if (input[end] === 0xff && next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        end++;
      }
    } else if (marker === 0xe0) {
      keep = length === 16 && input.toString("latin1", data, data + 5) === "JFIF\0";
    } else if (marker === 0xee) {
      keep = length === 14 && input.toString("latin1", data, data + 5) === "Adobe";
    } else if (marker !== 0xc4 && marker !== 0xdb && marker !== 0xdd) {
      if (marker < 0xe0 || (marker > 0xef && marker !== 0xfe)) return null;
      keep = false;
    }
    if (keep) written += input.copy(output, written, offset, end);
    offset = end;
  }
  return null;
}

function losslessWebpAllowed(width: number, height: number, codedBytes: number): boolean {
  const blocks = Math.ceil(width / 4) * Math.ceil(height / 4);
  return codedBytes <= MAX_LOSSLESS_WEBP_BYTES || blocks <= MAX_LOSSLESS_WEBP_GROUPS;
}

function webpBitstreamSize(input: Buffer, type: string, data: number, length: number): number[] | null {
  if (type === "VP8L") {
    if (length < 5 || input[data] !== 0x2f) return null;
    const bits = input.readUInt32LE(data + 1);
    if (bits >>> 29 !== 0) return null;
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  const keyFrame = length >= 10 && (input[data] & 1) === 0 && input.readUIntBE(data + 3, 3) === 0x9d012a;
  if (!keyFrame) return null;
  return [input.readUInt16LE(data + 6) & 0x3fff, input.readUInt16LE(data + 8) & 0x3fff];
}

/** Rebuilds a still WebP from its bitstream and alpha plane, without ICC, EXIF, XMP or animation. */
function sanitizeWebp(input: Buffer): Buffer | null {
  const total = input.readUInt32LE(4) + 8;
  if (total > input.length || total < 20) return null;
  let offset = 12;
  let extended: Buffer | null = null;
  let alpha: Buffer | null = null;
  while (offset + 8 <= total) {
    const type = input.toString("latin1", offset, offset + 4);
    const length = input.readUInt32LE(offset + 4);
    const data = offset + 8;
    const end = data + length + (length % 2);
    if (end > total) return null;
    if (type === "VP8X") {
      // Bit 1 of the flags declares an animation.
      if (offset !== 12 || length !== 10 || input[data] & 2) return null;
      extended = Buffer.from(input.subarray(offset, end));
    } else if (type === "ALPH") {
      if (!extended || alpha || length < 2) return null;
      alpha = input.subarray(offset, end);
    } else if (type === "VP8 " || type === "VP8L") {
      const size = webpBitstreamSize(input, type, data, length);
      if (!size || !allowedSize(size[0], size[1])) return null;
      if (
        extended &&
        (extended.readUIntLE(12, 3) + 1 !== size[0] || extended.readUIntLE(15, 3) + 1 !== size[1])
      )
        return null;
      if (alpha && type === "VP8L") return null;
      // Alpha method 1 embeds the same lossless coding.
      const losslessBytes = type === "VP8L" ? length : alpha && (alpha[8] & 3) === 1 ? alpha.length : 0;
      if (!losslessWebpAllowed(size[0], size[1], losslessBytes)) return null;
      const parts = [input.subarray(0, 12)];
      if (extended && alpha) {
        extended.fill(0, 8, 12);
        extended[8] = 0x10;
        parts.push(extended, alpha);
      }
      parts.push(input.subarray(offset, end));
      const output = Buffer.concat(parts);
      output.writeUInt32LE(output.length - 8, 4);
      return output;
    } else if (type === "ANIM" || type === "ANMF") {
      return null;
    }
    offset = end;
  }
  return null;
}

/**
 * Reads the container before any native decoder does. The result has verified dimensions and a single frame, and
 * carries no metadata that a decoder could expand. Malformed files and all other formats return null.
 */
export function sanitizeRaster(input: Buffer): RasterImage | null {
  let format: RasterFormat;
  let bytes: Buffer | null;
  if (input.subarray(0, 8).equals(PNG_SIGNATURE)) {
    format = "png";
    bytes = sanitizePng(input);
  } else if (input[0] === 0xff && input[1] === 0xd8) {
    format = "jpeg";
    bytes = sanitizeJpeg(input);
  } else if (input.toString("latin1", 0, 4) === "RIFF" && input.toString("latin1", 8, 12) === "WEBP") {
    format = "webp";
    bytes = sanitizeWebp(input);
  } else {
    return null;
  }
  return bytes && { format, bytes };
}
