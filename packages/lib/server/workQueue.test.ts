import { expect, it, vi } from "vitest";
import { createWorkQueue } from "./workQueue";

it("frees the slot of a job that throws before returning a promise", async () => {
  const enqueue = createWorkQueue({ active: 1, waiting: 1, deadlineMs: 200 });
  const broken = () => {
    throw new Error("broken");
  };
  const results = await Promise.allSettled([enqueue(broken), enqueue(broken)]);
  expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  expect(await enqueue(async () => "next")).toBe("next");
});

it("does not start an expired waiter when a job settles before the deadline timer runs", async () => {
  const enqueue = createWorkQueue({ active: 1, waiting: 1, deadlineMs: 20 });
  let finish = () => {};
  const running = enqueue(() => new Promise<void>((resolve) => (finish = resolve)));
  const expired = vi.fn(async () => "late");
  const waiter = enqueue(expired);
  // Blocking the event loop lets the deadline pass while its timer cannot run; the job then settles first.
  const start = performance.now();
  while (performance.now() - start < 40);
  finish();
  await running;
  expect(await waiter).toBeNull();
  expect(expired).not.toHaveBeenCalled();
  expect(await enqueue(async () => "next")).toBe("next");
});
