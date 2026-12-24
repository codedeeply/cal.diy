import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpError } from "@calcom/lib/http-error";
import { afterAll, beforeAll, expect, it } from "vitest";
import { basecampFetch } from "./request";

const secret = "refresh-secret";
let server: Server;
let origin: string;
let followed = 0;

// The shared test setup replaces fetch; only the real one shows how a refused redirect fails.
beforeAll(async () => {
  fetchMock.disableMocks();
  server = createServer((req, res) => {
    if (req.url === "/followed") followed++;
    res.writeHead(302, { location: "/followed" }).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  fetchMock.enableMocks();
  await new Promise((done) => server.close(done));
});

it.each([
  ["a redirect", () => origin],
  ["an unreachable server", () => "http://127.0.0.1:1"],
  // Node puts the whole address into this error's message.
  ["an unusable address", () => "http://["],
])("turns %s into a 502 that reveals no address or token", async (_, base) => {
  const error = await basecampFetch(`${base()}/token?refresh_token=${secret}`, {
    headers: { Authorization: `Bearer ${secret}` },
  }).catch((reason) => reason);
  expect(error).toBeInstanceOf(HttpError);
  expect(error.statusCode).toBe(502);
  expect(error.cause).toBeUndefined();
  expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toMatch(
    /refresh-secret|token\?|http:/
  );
  expect(followed).toBe(0);
});
