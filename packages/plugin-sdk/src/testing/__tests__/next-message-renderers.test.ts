import { expect, it, vi } from "vitest";
import { definePlugin } from "../../next.js";
import {
  messageDirective,
  codeFenceRenderer,
  type CodeFenceRendererProps,
  type MessageDirectiveProps,
} from "../../slot-contracts.js";
import { collectPluginAppRegistrations as collect } from "../../internal/plugin-app-collector.js";
import { loadPluginApp } from "../app.js";

it("preserves directive and fence components for the native message renderer", async () => {
  const directive = (props: MessageDirectiveProps) => props.source;
  const fence = (props: CodeFenceRendererProps) =>
    props.status === "closed" ? props.code : null;
  const loaded = await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.register(messageDirective, {
          id: "card",
          component: directive,
        });
        ctx.slots.register(codeFenceRenderer, {
          id: "block",
          languages: ["demo", "demo-alt"],
          component: fence,
        });
      },
    }),
  );
  expect(loaded.messageDirectives).toEqual([
    { id: "card", component: directive },
  ]);
  expect(loaded.codeFenceRenderers).toEqual([
    { id: "block", languages: ["demo", "demo-alt"], component: fence },
  ]);
});
it("validates shared IDs and language claims across entry styles", () => {
  function entry(target: "card" | "block") {
    return definePlugin({
      runtime: "app",
      inject: ["slots", "legacy"],
      apply(ctx) {
        const component = vi.fn(() => null);
        ctx.legacy.slots.messageDirective({ id: "card", component });
        ctx.legacy.slots.experimental_codeFenceRenderer({
          id: "first",
          languages: ["demo"],
          component,
        });
        if (target === "card")
          ctx.slots.register(messageDirective, { id: "card", component });
        else
          ctx.slots.register(codeFenceRenderer, {
            id: "other",
            languages: ["demo"],
            component,
          });
      },
    });
  }
  expect(() => collect(entry("card"))).toThrow(/duplicate id/);
  expect(() => collect(entry("block"))).toThrow(/demo/);
});
