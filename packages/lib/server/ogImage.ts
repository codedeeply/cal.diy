import { CAL_URL, WEBAPP_URL } from "../constants";
import { readStoredAvatar } from "./avatar";
import { decodeOgImage } from "./boundedImage";
import { readBundledImage, readDefaultAvatar } from "./bundledImage";
import { type OgImageResult, REFUSED, UNAVAILABLE } from "./ogImageResult";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const STORED_AVATAR_PATH = /^\/api\/avatar\/([a-z0-9-]{1,64})\.png$/i;

/** The key in an address that our own upload code writes. Its host is compared as text, never parsed or contacted. */
function storedAvatarKey(input: string): string | undefined {
  const origin = [CAL_URL, WEBAPP_URL].find((url) => input.startsWith(`${url}/`)) ?? "";
  return STORED_AVATAR_PATH.exec(input.slice(origin.length))?.[1];
}

/**
 * Anyone can call the preview route with any address, so an address only selects a picture that this site already holds.
 * It is never requested, and any other address is drawn without a picture.
 */
export async function loadOgImage(input: string | null | undefined): Promise<OgImageResult> {
  if (!input) return { image: null, outcome: "complete" };
  try {
    let bundled = await readBundledImage(input);
    if (!bundled) {
      const key = storedAvatarKey(input);
      if (!key) return REFUSED;
      const bytes = await readStoredAvatar(key);
      if (bytes) return bytes.byteLength > MAX_IMAGE_BYTES ? REFUSED : await decodeOgImage(bytes);
      bundled = await readDefaultAvatar();
    }
    return bundled.bytes ? await decodeOgImage(bundled.bytes, bundled.svg) : UNAVAILABLE;
  } catch {
    // The preview is drawn without the picture, and a later request may succeed.
    return UNAVAILABLE;
  }
}
