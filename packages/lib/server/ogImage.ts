import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { isIP } from "node:net";
import process from "node:process";
import { WEBAPP_URL } from "../constants";
import { isBlockedHostname, isPrivateIP } from "../ssrfProtection";
import { decodeOgImage } from "./boundedImage";
import { isDefaultAvatarRedirect, readBundledImage } from "./bundledImage";
import { requestPinnedImage } from "./pinnedHttp";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function withinDeadline<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      }
    );
  });
}

async function permitted(url: URL, allowDevelopmentOrigin: boolean): Promise<LookupAddress[] | null> {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  // Only the explicitly configured development loopback origin is exempt, not redirect targets from public URLs.
  const developmentLoopback =
    allowDevelopmentOrigin &&
    url.origin === new URL(WEBAPP_URL).origin &&
    ["localhost", "127.0.0.1", "::1"].includes(hostname);
  if (!developmentLoopback && isBlockedHostname(hostname)) return null;
  try {
    const family = isIP(hostname);
    const addresses = family ? [{ address: hostname, family }] : await dns.lookup(hostname, { all: true });
    const allowed =
      addresses.length > 0 &&
      addresses.every(
        ({ address }) =>
          !isPrivateIP(address) || (developmentLoopback && ["127.0.0.1", "::1"].includes(address))
      );
    return allowed ? addresses : null;
  } catch {
    return null;
  }
}

async function loadBundledImage(input: string): Promise<{ image: string | null } | undefined> {
  const bundled = await readBundledImage(input);
  if (!bundled) return undefined;
  return { image: bundled.bytes && (await decodeOgImage(bundled.bytes, bundled.svg)) };
}

/** Fetch here so ImageResponse never receives an unvalidated remote image URL. */
export async function loadOgImage(input: string | null | undefined): Promise<string | null> {
  if (!input) return null;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error("OG image network deadline exceeded")), 5_000);
  const { signal } = controller;
  try {
    const bundled = await loadBundledImage(input);
    if (bundled) return bundled.image;
    let url = new URL(input, WEBAPP_URL);
    // Noncanonical/absolute SVG-looking URLs are not identifiers for bundled assets.
    if (url.pathname.toLowerCase().endsWith(".svg")) return null;
    const allowDevelopmentOrigin =
      process.env.NODE_ENV === "development" && url.origin === new URL(WEBAPP_URL).origin;
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted();
      const addresses = await withinDeadline(permitted(url, allowDevelopmentOrigin), signal);
      if (!addresses) return null;
      signal.throwIfAborted();
      const response = await withinDeadline(requestPinnedImage(url, addresses, signal), signal);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location) return null;
        if (isDefaultAvatarRedirect(location)) return (await loadBundledImage(location))?.image ?? null;
        url = new URL(location, url);
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return null;
      }
      if (response.headers.get("content-type")?.toLowerCase().includes("svg")) {
        await response.body.cancel();
        return null;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await withinDeadline(reader.read(), signal);
          if (done) break;
          size += value.byteLength;
          if (size > MAX_IMAGE_BYTES) return null;
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      clearTimeout(deadline);
      return await decodeOgImage(Buffer.concat(chunks));
    }
  } catch {
    // Missing, invalid or unreachable images use the existing text-only rendering.
  } finally {
    clearTimeout(deadline);
  }
  return null;
}
