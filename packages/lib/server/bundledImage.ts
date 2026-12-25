import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { appStoreMetadata } from "@calcom/app-store/apps.metadata.generated";
import { AVATAR_FALLBACK, CAL_URL, WEBAPP_URL } from "../constants";

type BundledImage = { relative: string; svg: boolean };
type BundledBytes = { bytes: Buffer | null; svg: boolean };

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

function findBundledImage(input: string): BundledImage | undefined {
  // getUserAvatarUrl() builds the absolute form. The whole string must match; its host is never parsed or contacted.
  if ([AVATAR_FALLBACK, CAL_URL + AVATAR_FALLBACK, WEBAPP_URL + AVATAR_FALLBACK].includes(input))
    return defaultAvatar;
  return assets.get(input);
}

/** Only exact identifiers select local bytes; URL hostnames never establish trust. */
export async function readBundledImage(input: string): Promise<BundledBytes | undefined> {
  const asset = findBundledImage(input);
  return asset && readAsset(asset);
}

/** The picture for a person without a stored photo. */
export function readDefaultAvatar(): Promise<BundledBytes> {
  return readAsset(defaultAvatar);
}

async function readAsset(asset: BundledImage): Promise<BundledBytes> {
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
    // The caller must be able to tell a missing file from an unknown address.
    return { bytes: null, svg: asset.svg };
  }
}
