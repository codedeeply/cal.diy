import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { appStoreMetadata } from "@calcom/app-store/apps.metadata.generated";

const assets = new Map<string, { relative: string; svg: boolean }>();
for (const [directory, metadata] of Object.entries(appStoreMetadata)) {
  const meta: { logo?: string; dirName?: string; isTemplate?: boolean } = metadata;
  if (!meta.logo) continue;
  const path = meta.logo.startsWith("/app-store/")
    ? meta.logo
    : `/app-store/${meta.isTemplate ? "templates/" : ""}${meta.dirName ?? directory}/${meta.logo}`;
  if (!/^\/app-store\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+\.(?:svg|png|jpe?g|webp)$/i.test(path)) continue;
  const asset = { relative: path.slice("/app-store/".length), svg: path.toLowerCase().endsWith(".svg") };
  assets.set(path, asset);
  assets.set(`/api${path}`, asset);
}

/** Only exact metadata asset identifiers select local bytes; URL hostnames never establish trust. */
export async function readBundledAppLogo(
  input: string
): Promise<{ bytes: Buffer | null; svg: boolean } | undefined> {
  const asset = assets.get(input);
  if (!asset) return undefined;
  try {
    let file = join(process.cwd(), "public", "app-store");
    if ((await lstat(file)).isSymbolicLink()) throw new Error("Linked asset root");
    for (const segment of asset.relative.split("/")) {
      file = join(file, segment);
      if ((await lstat(file)).isSymbolicLink()) throw new Error("Linked app asset");
    }
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid bundled logo");
    return { bytes: await readFile(file), svg: asset.svg };
  } catch {
    // A missing standalone asset must not turn into a network SVG fetch.
    return { bytes: null, svg: asset.svg };
  }
}
