import type { LookupAddress } from "node:dns";
import http, { type ClientRequest, type IncomingMessage } from "node:http";
import https, { type RequestOptions } from "node:https";
import { isIP, type TcpNetConnectOpts } from "node:net";
import { checkServerIdentity } from "node:tls";
import { ImageTooLargeError } from "./ogImageResult";

/** Internal transport: addresses must come from the caller's per-hop policy check. */
export function requestPinnedImage(
  url: URL,
  addresses: LookupAddress[],
  signal?: AbortSignal
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let req: ClientRequest | undefined;
    let incoming: IncomingMessage | undefined;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
      incoming?.destroy();
      req?.destroy();
    };
    const finish = (response: Response) => {
      if (settled) return;
      settled = true;
      resolve(response);
      incoming?.destroy();
      req?.destroy();
    };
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
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000),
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
    req = request(url, options, (res) => {
      incoming = res;
      res.once("error", fail);
      res.once("aborted", () => fail(new Error("Incomplete OG image response")));
      res.once("close", () => {
        if (!settled) fail(new Error("OG image response closed early"));
      });
      const status = res.statusCode ?? 502;
      if (status < 200 || status > 599 || status === 204 || status === 205) {
        fail(new Error("Unsupported OG image response status"));
        return;
      }
      if (status < 200 || status >= 300) {
        try {
          const headers = new Headers();
          if (res.headers.location) headers.set("location", res.headers.location);
          // Redirects are returned to the policy layer, never followed by this transport.
          finish(new Response(null, { status, headers }));
        } catch {
          fail(new Error("Invalid OG image response"));
        }
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        size += chunk.byteLength;
        if (size > 10 * 1024 * 1024) {
          fail(new ImageTooLargeError("OG image exceeds size limit"));
          return;
        }
        chunks.push(chunk);
      });
      res.once("end", () => {
        if (settled) return;
        try {
          finish(new Response(new Uint8Array(Buffer.concat(chunks)), { status }));
        } catch {
          fail(new Error("Invalid OG image body"));
        }
      });
    });
    req.once("error", fail);
    req.once("abort", () => fail(new Error("OG image request aborted")));
    req.once("close", () => {
      if (!incoming) fail(new Error("OG image request closed before response"));
    });
    req.once("upgrade", (_res, socket) => {
      socket.destroy();
      fail(new Error("OG image protocol upgrade refused"));
    });
    req.end();
  });
}
