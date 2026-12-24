import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({ request: vi.fn(), lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ default: { lookup: mocks.lookup } }));
vi.mock("node:http", () => ({ default: { request: mocks.request } }));
vi.mock("node:https", () => ({ default: { request: mocks.request } }));

describe("remote image transport always settles safely", () => {
  afterEach(() => vi.clearAllMocks());

  it.each([
    204,
    205,
    600,
    999,
    "upgrade",
    "abort",
    "close",
    "stream-error",
    "request-close",
  ] as const)("falls back once for %s without throwing out of an event callback", async (outcome) => {
    mocks.lookup.mockResolvedValue([{ address: "93.184.215.14", family: 4 }]);
    const thrown: unknown[] = [];
    mocks.request.mockImplementation((_url, _options, respond: (res: IncomingMessage) => void) => {
      const req = new EventEmitter();
      const res = Object.assign(new EventEmitter(), {
        statusCode: typeof outcome === "number" ? outcome : 200,
        headers: {},
        destroy: vi.fn(),
      });
      return Object.assign(req, {
        destroy: vi.fn(),
        end() {
          queueMicrotask(() => {
            try {
              if (outcome === "upgrade") {
                req.emit("upgrade", res, { destroy: vi.fn() }, Buffer.alloc(0));
              } else if (outcome === "request-close") {
                req.emit("close");
              } else {
                respond(res as IncomingMessage);
                if (outcome === "abort") res.emit("aborted");
                else if (outcome === "close") res.emit("close");
                else if (outcome === "stream-error") res.emit("error", new Error("stream failed"));
                else res.emit("data", Buffer.from("not an image"));
                res.emit("end");
                res.emit("close");
              }
            } catch (error) {
              // Capture old event-callback throws without crashing a worker or leaving a long-lived request.
              thrown.push(error);
              req.emit("error", error);
            }
          });
        },
      });
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("unsettled"), 100);
    });
    try {
      expect(await Promise.race([loadOgImage("https://avatars.example/a"), deadline])).toMatchObject({
        image: null,
      });
      expect(thrown).toEqual([]);
    } finally {
      clearTimeout(timer);
    }
  }, 500);
});
