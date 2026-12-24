import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOgImage } from "./ogImage";

const mocks = vi.hoisted(() => ({
  metadata: vi.fn(),
  toBuffer: vi.fn(),
  timeout: vi.fn(),
  png: vi.fn(),
  destroy: vi.fn(),
}));
vi.mock("sharp", () => {
  const pipeline = mocks;
  mocks.timeout.mockReturnValue(pipeline);
  mocks.png.mockReturnValue(pipeline);
  return { default: vi.fn(() => pipeline) };
});
vi.mock("node:dns/promises", () => ({
  default: { lookup: vi.fn(async () => [{ address: "93.184.215.14", family: 4 }]) },
}));
vi.mock("./pinnedHttp", () => ({
  requestPinnedImage: vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))),
}));
describe("bounded decoder wait", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it.each([
    "metadata",
    "pixels",
  ])("bounds stalled %s work without running an expensive payload", async (stage) => {
    vi.useFakeTimers();
    mocks.metadata.mockImplementation(() =>
      stage === "metadata"
        ? new Promise(() => {})
        : Promise.resolve({ format: "png", width: 2, height: 2, pages: 1 })
    );
    mocks.toBuffer.mockImplementation(() => new Promise(() => {}));
    let done = false;
    const result = loadOgImage("https://avatars.example/a").then((value) => {
      done = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(2_001);
    expect(done).toBe(true);
    expect(await result).toBeNull();
    expect(mocks.destroy).toHaveBeenCalled();
    expect(mocks.timeout).toHaveBeenCalledWith({ seconds: 1 });
  });
});
