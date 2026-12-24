import sharp from "sharp";

const MAX_PIXELS = 4 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function rasterFormat(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")
    return "webp";
  return null;
}

/** Unknown remote bytes never enter an SVG/text/gzip decoder, regardless of declared MIME type. */
export async function decodeOgImage(bytes: Buffer, trustedSvg = false): Promise<string | null> {
  const format = rasterFormat(bytes);
  if (!format && !trustedSvg) return null;
  const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "warning", unlimited: false }).timeout({
    seconds: 1,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  try {
    const work = async () => {
      const metadata = await image.metadata();
      if (
        expired ||
        metadata.format !== (format ?? "svg") ||
        !metadata.width ||
        !metadata.height ||
        metadata.width > MAX_DIMENSION ||
        metadata.height > MAX_DIMENSION ||
        metadata.width * metadata.height > MAX_PIXELS ||
        (metadata.pages ?? 1) !== 1 ||
        (metadata.pageHeight && metadata.pageHeight !== metadata.height)
      )
        return null;
      const png = await image.png().toBuffer();
      if (expired) return null;
      return `data:image/png;base64,${png.toString("base64")}`;
    };
    return await Promise.race([
      work(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          // destroy/libvips timeout are cooperative, not a hard native-work kill; pixel/frame caps remain essential.
          expired = true;
          image.destroy();
          resolve(null);
        }, 2_000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    image.destroy();
  }
}
