import sharp from "sharp";
import { sanitizeRaster } from "./rasterContainer";

/** The preview shows images at 160-172 px, plus a blurred backdrop. */
const OUTPUT_SIZE = 512;
/** Bundled logos declare up to 3004 px square, but librsvg only rasterizes them at OUTPUT_SIZE. */
const MAX_TRUSTED_SVG_PIXELS = 4096 * 4096;
const MAX_REMOTE_PIXELS = 4 * 1024 * 1024;
const DEADLINE_MS = 2_000;
const MAX_ACTIVE = 2;
const MAX_WAITING = 8;

let active = 0;
const waiting: (() => void)[] = [];

function startNext(): void {
  while (active < MAX_ACTIVE) {
    const start = waiting.shift();
    if (!start) return;
    active++;
    start();
  }
}

/**
 * Resolves to null when the queue is full or the deadline passes. Native work cannot be cancelled, so a running job
 * keeps its slot until it really settles, even after the caller has stopped waiting.
 */
function withDecodeSlot(job: () => Promise<string | null>): Promise<string | null> {
  if (active >= MAX_ACTIVE && waiting.length >= MAX_WAITING) return Promise.resolve(null);
  return new Promise((resolve) => {
    const start = () => {
      job()
        .catch(() => null)
        .then((result) => {
          clearTimeout(timer);
          resolve(result);
          active--;
          startNext();
        });
    };
    const timer = setTimeout(() => {
      const position = waiting.indexOf(start);
      if (position !== -1) waiting.splice(position, 1);
      resolve(null);
    }, DEADLINE_MS);
    waiting.push(start);
    startNext();
  });
}

async function render(bytes: Buffer, isSvg: boolean): Promise<string> {
  const png = await sharp(bytes, {
    limitInputPixels: isSvg ? MAX_TRUSTED_SVG_PIXELS : MAX_REMOTE_PIXELS,
    failOn: "warning",
    unlimited: false,
  })
    .timeout({ seconds: 1 })
    // Vector logos are drawn at the target size; raster images are only ever reduced.
    .resize({ width: OUTPUT_SIZE, height: OUTPUT_SIZE, fit: "inside", withoutEnlargement: !isSvg })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** Unknown remote bytes never enter an SVG/text/gzip decoder, regardless of declared MIME type. */
export async function decodeOgImage(bytes: Buffer, trustedSvg = false): Promise<string | null> {
  if (trustedSvg) return withDecodeSlot(() => render(bytes, true));
  const image = sanitizeRaster(bytes);
  if (!image) return null;
  return withDecodeSlot(() => render(image.bytes, false));
}
