import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { isIP } from "node:net";
import process from "node:process";
import { WEBAPP_URL } from "../constants";
import { isBlockedHostname, isPrivateIP } from "../ssrfProtection";
import { decodeOgImage } from "./boundedImage";
import { isDefaultAvatarRedirect, readBundledImage } from "./bundledImage";
import { ImageTooLargeError, type OgImageResult, REFUSED, UNAVAILABLE } from "./ogImageResult";
import { requestPinnedImage } from "./pinnedHttp";
import { createWorkQueue } from "./workQueue";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const NETWORK_DEADLINE_MS = 5_000;

/**
 * Anyone can name a hostname that never answers, and a started lookup cannot be cancelled. By default Node lets only
 * two lookups run at once for the whole server, so this route may occupy just one of them.
 */
const enqueueLookup = createWorkQueue({ active: 1, waiting: 32, deadlineMs: NETWORK_DEADLINE_MS });

async function lookupAll(hostname: string, signal: AbortSignal): Promise<LookupAddress[]> {
  const addresses = await enqueueLookup(async () => {
    signal.throwIfAborted();
    return dns.lookup(hostname, { all: true });
  });
  if (!addresses) throw new Error("Too many or too slow OG image lookups");
  return addresses;
}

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

async function permitted(
  url: URL,
  allowDevelopmentOrigin: boolean,
  signal: AbortSignal
): Promise<LookupAddress[] | null> {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  // Only the explicitly configured development loopback origin is exempt, not redirect targets from public URLs.
  const developmentLoopback =
    allowDevelopmentOrigin &&
    url.origin === new URL(WEBAPP_URL).origin &&
    ["localhost", "127.0.0.1", "::1"].includes(hostname);
  if (!developmentLoopback && isBlockedHostname(hostname)) return null;
  const family = isIP(hostname);
  // A failed lookup rejects: unlike a refused address, it may succeed later.
  const addresses = family ? [{ address: hostname, family }] : await lookupAll(hostname, signal);
  const allowed =
    addresses.length > 0 &&
    addresses.every(
      ({ address }) =>
        !isPrivateIP(address) || (developmentLoopback && ["127.0.0.1", "::1"].includes(address))
    );
  return allowed ? addresses : null;
}

async function loadBundledImage(input: string): Promise<OgImageResult | undefined> {
  const bundled = await readBundledImage(input);
  if (!bundled) return undefined;
  return bundled.bytes ? decodeOgImage(bundled.bytes, bundled.svg) : UNAVAILABLE;
}

/** Fetch here so ImageResponse never receives an unvalidated remote image URL. */
export async function loadOgImage(input: string | null | undefined): Promise<OgImageResult> {
  if (!input) return { image: null, outcome: "complete" };
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(new Error("OG image network deadline exceeded")),
    NETWORK_DEADLINE_MS
  );
  const { signal } = controller;
  try {
    const bundled = await loadBundledImage(input);
    if (bundled) return bundled;
    if (!URL.canParse(input, WEBAPP_URL)) return REFUSED;
    let url = new URL(input, WEBAPP_URL);
    // Noncanonical/absolute SVG-looking URLs are not identifiers for bundled assets.
    if (url.pathname.toLowerCase().endsWith(".svg")) return REFUSED;
    const allowDevelopmentOrigin =
      process.env.NODE_ENV === "development" && url.origin === new URL(WEBAPP_URL).origin;
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted();
      const addresses = await withinDeadline(permitted(url, allowDevelopmentOrigin, signal), signal);
      if (!addresses) return REFUSED;
      signal.throwIfAborted();
      const response = await withinDeadline(requestPinnedImage(url, addresses, signal), signal);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location) return UNAVAILABLE;
        if (isDefaultAvatarRedirect(location)) return (await loadBundledImage(location)) ?? UNAVAILABLE;
        url = new URL(location, url);
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return UNAVAILABLE;
      }
      if (response.headers.get("content-type")?.toLowerCase().includes("svg")) {
        await response.body.cancel();
        return REFUSED;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await withinDeadline(reader.read(), signal);
          if (done) break;
          size += value.byteLength;
          if (size > MAX_IMAGE_BYTES) return REFUSED;
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      clearTimeout(deadline);
      return await decodeOgImage(Buffer.concat(chunks));
    }
  } catch (error) {
    // The preview is drawn without the image in either case.
    return error instanceof ImageTooLargeError ? REFUSED : UNAVAILABLE;
  } finally {
    clearTimeout(deadline);
  }
  return REFUSED;
}
