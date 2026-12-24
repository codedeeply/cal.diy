import type { CredentialPayload } from "@calcom/types/Credential";
import type { NextApiRequest } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BuildCalendarService from "../lib/CalendarService";
import { basecampId } from "../lib/request";
import { handler } from "./projectMutation";
import { handler as projectsHandler } from "./projects";

const mocks = vi.hoisted(() => ({
  keys: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@calcom/app-store/_utils/getAppKeysFromSlug", () => ({ default: mocks.keys }));
vi.mock("@calcom/app-store/basecamp3/lib/helpers", () => ({ refreshAccessToken: mocks.refresh }));
vi.mock("@calcom/prisma", () => {
  const prisma = { credential: { findFirst: mocks.findFirst, update: mocks.update } };
  return { default: prisma, prisma };
});
vi.mock("../lib/getBasecampKeys", () => ({ getBasecampKeys: mocks.keys }));
vi.mock("@calcom/lib/server/defaultHandler", () => ({ defaultHandler: vi.fn() }));
vi.mock("@calcom/lib/server/defaultResponder", () => ({ defaultResponder: vi.fn() }));

describe("Basecamp project request boundary", () => {
  const fetchMock = vi.fn();
  const request = (projectId: unknown) =>
    ({ session: { user: { id: 7 } }, body: { projectId } }) as NextApiRequest;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    mocks.keys.mockResolvedValue({ user_agent: "cal.diy" });
    mocks.findFirst.mockResolvedValue({
      id: 1,
      type: "basecamp3_other_calendar",
      key: { account: { id: 123 }, access_token: "test-token", expires_at: Date.now() + 60_000 },
    });
    fetchMock.mockResolvedValue(Response.json({ dock: [{ name: "schedule", id: 42 }] }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    "9007199254740992",
    "9007199254740993",
    "999999999999999999999999",
  ])("rejects unsafe stored numeric project ID %s before any request", async (id) => {
    await expect(handler(request(id))).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("stores the largest safe project ID without rounding", async () => {
    await handler(request("9007199254740991"));
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { key: expect.objectContaining({ projectId: Number.MAX_SAFE_INTEGER }) },
      })
    );
  });

  it.each([
    handler,
    projectsHandler,
  ])("does not select, refresh or send another app's credential", async (run) => {
    const other = {
      id: 99,
      type: "google_calendar",
      key: { account: { id: 123 }, access_token: "other-app-token", expires_at: Date.now() + 60_000 },
    };
    mocks.findFirst.mockImplementation(({ where }) =>
      Promise.resolve(where.type === "basecamp3_other_calendar" ? null : other)
    );
    await expect(run(request("123"))).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 7, type: "basecamp3_other_calendar" },
      })
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("rejects a wrong-app payload at refresh and calendar entry points too", async () => {
    const other = { id: 99, type: "google_calendar", key: {} } as CredentialPayload;
    const { refreshAccessToken } = await vi.importActual<typeof import("../lib/helpers")>("../lib/helpers");
    await expect(refreshAccessToken(other)).rejects.toMatchObject({ statusCode: 403 });
    expect(() => BuildCalendarService(other)).toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
  });

  it("keeps the documented decimal project request and refuses redirect following", async () => {
    await expect(handler(request("2085958504"))).resolves.toEqual({
      message: "Updated project successfully",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://3.basecampapi.com/123/projects/2085958504.json",
      expect.objectContaining({ redirect: "error" })
    );
    expect(mocks.update).toHaveBeenCalledOnce();
  });

  it.each([
    "../people",
    "12%2F34",
    "12/34",
    "12?x=1",
    "12#fragment",
    "",
    "12\n",
    123,
    null,
    {},
  ])("rejects invalid project input %j before any request", async (value) => {
    await expect(handler(request(value))).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.keys).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("rejects a redirect response without updating stored credentials", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "http://127.0.0.1" } })
    );
    await expect(handler(request("123"))).rejects.toMatchObject({ statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("reports a rejected request as 502 without updating stored credentials", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("unexpected redirect") }));
    await expect(handler(request("123"))).rejects.toMatchObject({ statusCode: 502 });
    const { refreshAccessToken } = await vi.importActual<typeof import("../lib/helpers")>("../lib/helpers");
    const credential = { id: 1, type: "basecamp3_other_calendar", key: { refresh_token: "old" } };
    await expect(refreshAccessToken(credential as CredentialPayload)).rejects.toMatchObject({
      statusCode: 502,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("validates persisted account and resource identifiers too", () => {
    expect(basecampId(123)).toBe("123");
    expect(basecampId("123")).toBe("123");
    for (const value of ["../123", "12%2f34", "12?x", "12#x", "12\n", -1, 1.5, Number.NaN]) {
      expect(() => basecampId(value)).toThrow();
    }
  });
});
