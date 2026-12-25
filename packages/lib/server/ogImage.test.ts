import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAL_URL, WEBAPP_URL } from "../constants";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({ findAvatar: vi.fn() }));
vi.mock("@calcom/prisma", () => ({ prisma: { avatar: { findUnique: mocks.findAvatar } } }));

const KEY = "0b8f3a52-6f0e-4c56-9d0c-0a6a4c1f2e11";
const refused = { image: null, outcome: "refused" };
const unavailable = { image: null, outcome: "unavailable" };

describe("OG preview pictures", () => {
  let png: Buffer;
  let network: ReturnType<typeof vi.fn>[];

  beforeEach(async () => {
    vi.clearAllMocks();
    png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "white" } })
      .png()
      .toBuffer();
    mocks.findAvatar.mockResolvedValue({ data: `data:image/png;base64,${png.toString("base64")}` });
    const refuse = () => {
      throw new Error("A preview picture must not cause a network request");
    };
    const fetchMock = vi.fn(refuse);
    vi.stubGlobal("fetch", fetchMock);
    network = [
      fetchMock,
      vi.spyOn(dns, "lookup").mockImplementation(refuse),
      vi.spyOn(http, "request").mockImplementation(refuse),
      vi.spyOn(https, "request").mockImplementation(refuse),
    ] as unknown as ReturnType<typeof vi.fn>[];
  });
  afterEach(() => {
    for (const call of network) expect(call).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    `/api/avatar/${KEY}.png`,
    `${CAL_URL}/api/avatar/${KEY}.png`,
    `${WEBAPP_URL}/api/avatar/${KEY}.png`,
  ])("reads a stored photo from the database: %s", async (input) => {
    const { image, outcome } = await loadOgImage(input);
    expect(image).toMatch(/^data:image\/png;base64,/);
    expect(outcome).toBe("complete");
    expect(mocks.findAvatar).toHaveBeenCalledWith({ where: { objectKey: KEY }, select: { data: true } });
  });

  it.each([
    "https://avatars.example/avatar.png",
    "http://avatars.example/a.png",
    `https://avatars.example/api/avatar/${KEY}.png`,
    `//avatars.example/api/avatar/${KEY}.png`,
    `${WEBAPP_URL}@avatars.example/api/avatar/${KEY}.png`,
    `${WEBAPP_URL}.avatars.example/api/avatar/${KEY}.png`,
    `/api/avatar/${KEY}.png?x=1`,
    `/api/avatar/${KEY}.png#x`,
    `/api/avatar/${KEY}.png\n`,
    `/api/avatar/${KEY}`,
    "/api/avatar/../logo.png",
    "/api/avatar/%2e%2e.png",
    `/x/../api/avatar/${KEY}.png`,
    "/api/logo",
    "/app-store/unknown/icon.svg",
    "file:///etc/passwd",
    "data:image/png;base64,abcd",
    "http://127.0.0.1/a",
    "http://169.254.169.254/latest",
    "http://localhost/a",
    "http://[",
  ])("draws no picture for an address the site does not hold: %s", async (input) => {
    expect(await loadOgImage(input)).toEqual(refused);
    expect(mocks.findAvatar).not.toHaveBeenCalled();
  });

  it.each([null, undefined, ""])("treats %j as no picture requested", async (input) => {
    expect(await loadOgImage(input)).toEqual({ image: null, outcome: "complete" });
  });

  it("lets a later request retry when the database fails", async () => {
    mocks.findAvatar.mockRejectedValueOnce(new Error("connection lost"));
    expect(await loadOgImage(`/api/avatar/${KEY}.png`)).toEqual(unavailable);
  });

  it("refuses stored data over 10 MiB before decoding it", async () => {
    mocks.findAvatar.mockResolvedValue({ data: "A".repeat(14 * 1024 * 1024) });
    expect(await loadOgImage(`/api/avatar/${KEY}.png`)).toEqual(refused);
  });
});
