import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { appStoreMetadata } from "@calcom/app-store/apps.metadata.generated";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadOgImage } from "./ogImage";

const request = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ default: { lookup: vi.fn(async () => []) } }));
vi.mock("./pinnedHttp", () => ({ requestPinnedImage: request }));

// Webex declares an .ico file, a format that neither Sharp nor the preview renderer can draw.
const UNSUPPORTED = ["/app-store/webex//icon.ico"];

const logos = Object.entries(appStoreMetadata).flatMap(([directory, metadata]) => {
  const { logo, dirName, isTemplate }: { logo?: string; dirName?: string; isTemplate?: boolean } = metadata;
  if (!logo) return [];
  if (logo.startsWith("/app-store/")) return [logo];
  return [`/app-store/${isTemplate ? "templates/" : ""}${dirName ?? directory}/${logo}`];
});

/** Mirrors apps/web/scripts/copy-app-store-static.js without writing into the real public directory. */
function copyStaticAssets(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") continue;
    const directory = join(source, entry.name);
    if (entry.name !== "static") {
      copyStaticAssets(directory, join(target, entry.name));
      continue;
    }
    mkdirSync(target, { recursive: true });
    for (const file of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) copyFileSync(join(file.parentPath, file.name), join(target, basename(file.name)));
    }
  }
}

describe("every bundled app-store logo", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "og-all-logos-"));
    copyStaticAssets(resolve("packages/app-store"), join(root, "public/app-store"));
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });
  afterAll(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("covers the whole app store", () => {
    expect(logos.length).toBeGreaterThan(90);
  });

  it.each(UNSUPPORTED)("falls back to no image for %s", async (logo) => {
    expect(logos).toContain(logo);
    expect((await loadOgImage(logo)).image).toBeNull();
  });

  it.each(logos.filter((logo) => !UNSUPPORTED.includes(logo)))("renders %s", async (logo) => {
    expect(existsSync(join(root, "public", logo))).toBe(true);
    const output = (await loadOgImage(logo)).image;
    expect(output).toMatch(/^data:image\/png;base64,/);
    const image = sharp(Buffer.from(output?.split(",")[1] ?? "", "base64"));
    const { channels } = await image.stats();
    const info = await image.metadata();
    expect(Math.max(info.width, info.height)).toBeLessThanOrEqual(512);
    // A fully transparent result would mean that nothing was drawn.
    expect(channels.length < 4 || channels[3].max > 0).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});
