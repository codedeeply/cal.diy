import { expect, it } from "vitest";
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
