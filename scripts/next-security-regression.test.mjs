import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const workspaces = {
  "apps/web": "16.4.1",
  "apps/docs": "15.5.28",
  "packages/platform/examples/base": "16.4.1",
  "example-apps/credential-sync": "15.5.28",
};

async function checkWorkspace(workspace) {
  const require = createRequire(resolve(workspace, "package.json"));
  const version = workspaces[workspace];
  assert.ok(version, "workspace must have an approved Next.js version");
  assert.equal(require("./package.json").dependencies.next, version);
  assert.equal(require("next/package.json").version, version);
  const nextRequire = createRequire(require.resolve("next/package.json"));
  const sharp = nextRequire("sharp");
  assert.equal(sharp.versions.sharp, "0.35.5");
  const { imageOptimizer } = require("next/dist/server/image-optimizer");
  const source = { create: { width: 4, height: 4, channels: 3, background: "#123456" } };
  const png = await sharp(source).png().toBuffer();
  const avif = await sharp(source).avif().toBuffer();
  const optimize = (buffer) =>
    imageOptimizer(
      { buffer, etag: "isolated-fixture", cacheControl: "max-age=60" },
      { href: "/synthetic-image", width: 2, quality: 75, mimeType: "image/webp" },
      { images: { minimumCacheTTL: 60, dangerouslyAllowSVG: false }, experimental: {} },
      { isDev: false, silent: true }
    );

  const optimizedPng = await optimize(png);
  assert.equal(optimizedPng.contentType, "image/webp");
  assert.equal((await sharp(optimizedPng.buffer).metadata()).format, "webp");
  assert.equal((await sharp(optimizedPng.buffer).metadata()).width, 2);

  const optimizedAvif = await optimize(avif);
  assert.equal(optimizedAvif.contentType, "image/webp");
  assert.equal((await sharp(optimizedAvif.buffer).metadata()).format, "webp");
  assert.equal((await sharp(optimizedAvif.buffer).metadata()).width, 2);
  await assert.rejects(
    optimize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>')),
    (error) => error.statusCode === 400 && /not allowed/.test(error.message)
  );
}

if (process.argv[2]) {
  await checkWorkspace(process.argv[2]);
} else {
  for (const [workspace, version] of Object.entries(workspaces)) {
    test(`${workspace}: locked Next ${version}, native decoder and safe image behavior`, () => {
      // Sharp loader policy is process-global, so each Next branch needs isolation.
      const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), workspace], {
        encoding: "utf8",
        timeout: 30_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });
  }
}
