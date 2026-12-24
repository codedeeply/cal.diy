import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInContext } from "node:vm";

const require = createRequire(resolve("package.json"));
const { JSDOM } = require("jsdom");
const html = readFileSync("packages/embeds/embed-core/index.html", "utf8");

for (const value of [
  "synthetic-booking",
  `'"><img id="synthetic-injected" src=x onerror="window.injected=true">`,
]) {
  test(`playground popup parameters remain literal data: ${JSON.stringify(value)}`, () => {
    const url = new URL("https://embed.example.test/?nonResponsive");
    for (const key of ["popupRescheduleUid", "popupCancelUid", "calLink"]) url.searchParams.set(key, value);
    const dom = new JSDOM(html, { url: url.href, runScripts: "outside-only" });
    try {
      const { window } = dom;
      window.url = url;
      const scripts = [...window.document.querySelectorAll("script:not([src])")];
      const context = dom.getInternalVMContext();
      runInContext(
        scripts.find((script) => script.textContent.includes("function defineVariables")).textContent,
        context
      );
      for (const script of scripts.filter((script) => script.textContent.includes("dataset.calLink"))) {
        runInContext(script.textContent, context);
      }
      const button = (namespace) => window.document.querySelector(`[data-cal-namespace="${namespace}"]`);
      assert.equal(button("popupRescheduleWithReschedulePath").dataset.calLink, `reschedule/${value}`);
      assert.equal(button("popupRescheduleWithRescheduleUidParam").dataset.calLink, value);
      assert.deepEqual(JSON.parse(button("popupRescheduleWithRescheduleUidParam").dataset.calConfig), {
        "flag.coep": "true",
        rescheduleUid: value,
      });
      assert.equal(button("popupCancelBooking").dataset.calLink, `booking/${value}?cancel=true`);
      assert.equal(window.document.querySelector("#synthetic-injected"), null);
      assert.equal(window.injected, undefined);
    } finally {
      dom.window.close();
    }
  });
}
