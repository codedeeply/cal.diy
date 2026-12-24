import sharp from "sharp";
import { type OgImageResult, REFUSED, UNAVAILABLE } from "./ogImageResult";
import { sanitizeRaster } from "./rasterContainer";
import { createWorkQueue } from "./workQueue";

/** The preview shows images at 160-172 px, plus a blurred backdrop. */
const OUTPUT_SIZE = 512;
/** Bundled logos declare up to 3004 px square, but librsvg only rasterizes them at OUTPUT_SIZE. */
const MAX_TRUSTED_SVG_PIXELS = 4096 * 4096;
const MAX_REMOTE_PIXELS = 4 * 1024 * 1024;
const enqueue = createWorkQueue({ active: 2, waiting: 8, deadlineMs: 2_000 });

async function render(bytes: Buffer, isSvg: boolean): Promise<OgImageResult> {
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
  return { image: `data:image/png;base64,${png.toString("base64")}`, outcome: "complete" };
}

async function decode(bytes: Buffer, isSvg: boolean): Promise<OgImageResult> {
  try {
    return (await enqueue(() => render(bytes, isSvg))) ?? UNAVAILABLE;
  } catch (error) {
    // Sharp reports its own time limit as "timeout: N% complete"; any other failure is a broken file.
    return String(error).includes("timeout:") ? UNAVAILABLE : REFUSED;
  }
}

/** Unknown remote bytes never enter an SVG/text/gzip decoder, regardless of declared MIME type. */
export async function decodeOgImage(bytes: Buffer, trustedSvg = false): Promise<OgImageResult> {
  if (trustedSvg) return decode(bytes, true);
  const image = sanitizeRaster(bytes);
  if (!image) return REFUSED;
  return decode(image.bytes, false);
}
