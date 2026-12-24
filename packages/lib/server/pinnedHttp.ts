import type { LookupAddress } from "node:dns";
import http from "node:http";
import https, { type RequestOptions } from "node:https";
import { isIP, type TcpNetConnectOpts } from "node:net";
import { checkServerIdentity } from "node:tls";

/** Internal transport: addresses must come from the caller's per-hop policy check. */
export function requestPinnedImage(url: URL, addresses: LookupAddress[]): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (!addresses.length || !["http:", "https:"].includes(url.protocol)) {
      reject(new Error("Missing validated image destination"));
      return;
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const options: RequestOptions & Pick<TcpNetConnectOpts, "autoSelectFamily"> = {
      // A one-use agent prevents pooled sockets or cached TLS sessions bypassing this hop's check.
      agent: false,
      autoSelectFamily: true,
      headers: { Host: url.host },
      servername: isIP(hostname) ? "" : hostname,
      rejectUnauthorized: true,
      checkServerIdentity,
      signal: AbortSignal.timeout(5_000),
      lookup: (requestedHostname, lookupOptions, callback) => {
        if (requestedHostname !== hostname) {
          callback(new Error("Unexpected image hostname"), "");
          return;
        }
        if (lookupOptions.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    };
    const request = url.protocol === "https:" ? https.request : http.request;
    const req = request(url, options, (res) => {
      const status = res.statusCode ?? 502;
      if (status < 200 || status >= 300) {
        const headers = new Headers();
        if (res.headers.location) headers.set("location", res.headers.location);
        // Redirects are returned to the policy layer, never followed by this transport.
        res.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > 10 * 1024 * 1024) {
          req.destroy(new Error("OG image exceeds size limit"));
          return;
        }
        chunks.push(chunk);
      });
      res.once("end", () => resolve(new Response(new Uint8Array(Buffer.concat(chunks)), { status })));
      res.once("error", reject);
      res.once("aborted", () => reject(new Error("Incomplete OG image response")));
    });
    req.once("error", reject);
    req.end();
  });
}
