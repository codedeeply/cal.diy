import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { appStoreMetadata } from "@calcom/app-store/apps.metadata.generated";
import { AVATAR_FALLBACK, CAL_URL, WEBAPP_URL } from "../constants";

type BundledImage = { relative: string; svg: boolean };

const assets = new Map<string, BundledImage>();
for (const [directory, metadata] of Object.entries(appStoreMetadata)) {
  const meta: { logo?: string; dirName?: string; isTemplate?: boolean } = metadata;
  if (!meta.logo) continue;
  const path = meta.logo.startsWith("/app-store/")
    ? meta.logo
    : `/app-store/${meta.isTemplate ? "templates/" : ""}${meta.dirName ?? directory}/${meta.logo}`;
  if (!/^\/app-store\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+\.(?:svg|png|jpe?g|webp)$/i.test(path)) continue;
  const asset = { relative: path.slice(1), svg: path.toLowerCase().endsWith(".svg") };
  assets.set(path, asset);
  assets.set(`/api${path}`, asset);
}

const defaultAvatar: BundledImage = { relative: AVATAR_FALLBACK.slice(1), svg: true };

/** The absolute URL that our avatar route redirects to when a person has no stored photo. */
export function isDefaultAvatarRedirect(location: string): boolean {
  return location === new URL(AVATAR_FALLBACK, WEBAPP_URL).toString();
}

function findBundledImage(input: string): BundledImage | undefined {
  // getUserAvatarUrl() builds the absolute form. The whole string must match; its host is never parsed or contacted.
  if (input === AVATAR_FALLBACK || input === CAL_URL + AVATAR_FALLBACK || isDefaultAvatarRedirect(input))
    return defaultAvatar;
  return assets.get(input);
}

/** Only exact identifiers select local bytes; URL hostnames never establish trust. */
export async function readBundledImage(
  input: string
): Promise<{ bytes: Buffer | null; svg: boolean } | undefined> {
  const asset = findBundledImage(input);
  if (!asset) return undefined;
  try {
    const segments = asset.relative.split("/");
    const name = segments.pop() ?? "";
    let directory = join(process.cwd(), "public");
    for (const segment of segments) {
      directory = join(directory, segment);
      if ((await lstat(directory)).isSymbolicLink()) throw new Error("Linked bundled image");
    }
    // One handle for the check and the read, so the file cannot be swapped in between.
    const handle = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid bundled image");
      return { bytes: await handle.readFile(), svg: asset.svg };
    } finally {
      await handle.close();
    }
  } catch {
    // A missing standalone asset must not turn into a network SVG fetch.
    return { bytes: null, svg: asset.svg };
  }
}
