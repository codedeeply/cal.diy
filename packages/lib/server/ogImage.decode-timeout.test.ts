import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toBuffer: vi.fn(),
  timeout: vi.fn(),
  resize: vi.fn(),
  png: vi.fn(),
}));
vi.mock("sharp", () => {
  mocks.timeout.mockReturnValue(mocks);
  mocks.resize.mockReturnValue(mocks);
  mocks.png.mockReturnValue(mocks);
  return { default: vi.fn(() => mocks) };
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const unavailable = { image: null, outcome: "unavailable" };

describe("bounded decode queue", () => {
  let decodeOgImage: typeof import("./boundedImage").decodeOgImage;
  let finish: ((value: Buffer) => void)[];
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    ({ decodeOgImage } = await import("./boundedImage"));
    finish = [];
    mocks.toBuffer.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("stops waiting for stalled native work after two seconds", async () => {
    const result = decodeOgImage(png);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(await result).toEqual(unavailable);
    expect(mocks.timeout).toHaveBeenCalledWith({ seconds: 1 });
  });

  it("keeps the slot of an abandoned decode until its native work settles", async () => {
    const abandoned = [decodeOgImage(png), decodeOgImage(png)];
    await vi.advanceTimersByTimeAsync(2_001);
    expect(await Promise.all(abandoned)).toEqual([unavailable, unavailable]);

    const next = decodeOgImage(png);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sharp).toHaveBeenCalledTimes(2);
    finish[0](Buffer.from("late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sharp).toHaveBeenCalledTimes(3);
    finish[2](Buffer.from("ok"));
    expect((await next).image).toBe(`data:image/png;base64,${Buffer.from("ok").toString("base64")}`);
  });

  it("runs two decodes, queues eight and answers the rest with no image at once", async () => {
    const accepted = Array.from({ length: 10 }, () => decodeOgImage(png));
    expect(sharp).toHaveBeenCalledTimes(2);
    expect(await decodeOgImage(png)).toEqual(unavailable);
    for (let i = 0; i < 10; i++) {
      expect(finish.length).toBeLessThanOrEqual(i + 2);
      finish[i](Buffer.from("ok"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect((await Promise.all(accepted)).every((value) => value.outcome === "complete")).toBe(true);
  });

  it("frees the slot after a failed decode and drops expired queue entries", async () => {
    mocks.toBuffer.mockRejectedValueOnce(new Error("corrupt"));
    expect(await decodeOgImage(png)).toEqual({ image: null, outcome: "refused" });
    mocks.toBuffer.mockRejectedValueOnce(new Error("timeout: 40% complete"));
    expect(await decodeOgImage(png)).toEqual(unavailable);
    const all = Array.from({ length: 10 }, () => decodeOgImage(png));
    await vi.advanceTimersByTimeAsync(2_001);
    expect((await Promise.all(all)).every((value) => value.outcome === "unavailable")).toBe(true);
    finish[0](png);
    finish[1](png);
    await vi.advanceTimersByTimeAsync(0);
    // Two failures and two abandoned decodes; the eight expired entries never reached sharp.
    expect(sharp).toHaveBeenCalledTimes(4);
  });
});
