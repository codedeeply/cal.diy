import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBundledImage } from "./bundledImage";

const LOGO = "/app-store/caldavcalendar/icon.svg";

describe("readBundledImage", () => {
  let root: string;
  let directory: string;
  let file: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "og-bundled-links-"));
    directory = join(root, "public/app-store/caldavcalendar");
    file = join(directory, "icon.svg");
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, "<svg/>");
    vi.spyOn(process, "cwd").mockReturnValue(root);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("reads a regular file", async () => {
    expect((await readBundledImage(LOGO))?.bytes?.toString()).toBe("<svg/>");
  });

  it("refuses a linked file", async () => {
    renameSync(file, join(root, "outside.svg"));
    symlinkSync(join(root, "outside.svg"), file);
    expect(await readBundledImage(LOGO)).toEqual({ bytes: null, svg: true });
  });

  it("refuses a linked directory", async () => {
    renameSync(directory, join(root, "outside"));
    symlinkSync(join(root, "outside"), directory);
    expect(await readBundledImage(LOGO)).toEqual({ bytes: null, svg: true });
  });

  it("refuses a file over 1 MiB", async () => {
    truncateSync(file, 1024 * 1024 + 1);
    expect(await readBundledImage(LOGO)).toEqual({ bytes: null, svg: true });
  });
});
