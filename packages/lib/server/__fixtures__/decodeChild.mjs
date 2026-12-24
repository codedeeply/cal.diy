import { registerHooks } from "node:module";
import process from "node:process";

// Runs the real decoder on stdin bytes in a disposable process that kills itself at a hard memory limit.
const [target, limitMb, trusted] = process.argv.slice(2);
const guard = setInterval(() => {
  if (process.memoryUsage.rss() > Number(limitMb) * 1024 * 1024) process.kill(process.pid, "SIGKILL");
}, 5);
registerHooks({
  resolve(specifier, context, next) {
    const relative = specifier.startsWith("./") && !/\.[cm]?[jt]s$/.test(specifier);
    return next(relative && context.parentURL?.endsWith(".ts") ? `${specifier}.ts` : specifier, context);
  },
});
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { decodeOgImage } = await import(target);
const before = process.resourceUsage().maxRSS;
const result = await decodeOgImage(Buffer.concat(chunks), trusted === "trusted");
// Native work can outlive the decoder's own deadline, so keep measuring after it answers.
await new Promise((resolve) => setTimeout(resolve, 500));
clearInterval(guard);
process.stdout.write(
  JSON.stringify({
    decoded: result.outcome === "complete",
    beforeKb: before,
    peakKb: process.resourceUsage().maxRSS,
  })
);
