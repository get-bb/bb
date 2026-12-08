// @vitest-environment jsdom
import { Worker as NodeWorker } from "node:worker_threads";
import { defaultResolvedCodeTheme } from "@bb/domain";
import { disposeHighlighter, processFile } from "@pierre/diffs";
import { expect, it, vi } from "vitest";
import {
  acquirePierreWorkerPool,
  releasePierreWorkerPool,
} from "./pierre-worker-pool";

vi.mock("./diff-worker-pool", () => ({
  getDiffWorkerPoolSize: () => 1,
  createDiffWorker: () => {
    const url = import.meta.resolve("@pierre/diffs/worker/worker-portable.js");
    const worker = new NodeWorker(
      `
      const { parentPort } = require("node:worker_threads");
      globalThis.self = {
        addEventListener(type, listener) {
          if (type === "message") parentPort.on("message", data => listener({ data }));
        },
      };
      globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
      import(${JSON.stringify(url)});
      `,
      { eval: true },
    );
    const events = new EventTarget();
    worker.on("message", (data) =>
      events.dispatchEvent(new MessageEvent("message", { data })),
    );
    worker.on("error", (error) =>
      events.dispatchEvent(
        Object.assign(new Event("error"), { error, message: error.message }),
      ),
    );
    return Object.assign(events, {
      postMessage: worker.postMessage.bind(worker),
      terminate: worker.terminate.bind(worker),
    });
  },
}));

it("syntax-colors Pug, TypeScript and SCSS in a Vue diff rendered by the worker", async () => {
  const name = "Notice.vue";
  const source = (label: string) =>
    [
      '<template lang="pug">',
      `  section.notice ${label}`,
      "</template>",
      '<script setup lang="ts">',
      "const count = 3",
      "</script>",
      '<style lang="scss">',
      ".notice { &__title { color: $accent; } }",
      "</style>",
      "",
    ].join("\n");
  const patch = [
    "--- a/Notice.vue",
    "+++ b/Notice.vue",
    "@@ -1,9 +1,9 @@",
    ' <template lang="pug">',
    "-  section.notice Waiting",
    "+  section.notice Ready",
    " </template>",
    ' <script setup lang="ts">',
    " const count = 3",
    " </script>",
    ' <style lang="scss">',
    " .notice { &__title { color: $accent; } }",
    " </style>",
    "",
  ].join("\n");
  const diff = processFile(patch, {
    cacheKey: name,
    oldFile: { name, contents: source("Waiting") },
    newFile: { name, contents: source("Ready") },
  });
  if (diff === undefined) throw new Error("Fixture did not parse");
  const { dark, light } = defaultResolvedCodeTheme;
  const pool = acquirePierreWorkerPool({ dark, light });
  try {
    await pool.initialize();
    await pool.primeDiffHighlightCache(diff);
    const rendered = pool.getDiffResultCache(diff)?.result.code.additionLines;
    const tokenStyles = (lineIndex: number) => {
      const line = rendered?.[lineIndex];
      return line?.type === "element"
        ? line.children.flatMap((child) =>
            child.type === "element" &&
            typeof child.properties.style === "string"
              ? [child.properties.style]
              : [],
          )
        : [];
    };

    expect(
      new Set(tokenStyles(4)).size,
      "TypeScript syntax colors",
    ).toBeGreaterThan(1);
    expect(new Set(tokenStyles(1)).size, "Pug syntax colors").toBeGreaterThan(
      1,
    );
    expect(new Set(tokenStyles(7)).size, "SCSS syntax colors").toBeGreaterThan(
      1,
    );
  } finally {
    releasePierreWorkerPool();
    await disposeHighlighter();
  }
});
