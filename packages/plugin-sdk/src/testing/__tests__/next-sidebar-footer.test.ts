import { it, expect, vi } from "vitest";
import { definePlugin } from "../../next.js";
import {
  sidebarFooter,
  type SidebarFooterController,
} from "../../slot-contracts.js";
import { collectPluginAppRegistrations as collect } from "../../internal/plugin-app-collector.js";
import { makeActionContext } from "../fixtures.js";
import { loadPluginApp } from "../app.js";

it("returns the native disclosure controls and isolates the focused action input", async () => {
  const controls: SidebarFooterController[] = [];
  const seen = vi.fn();
  const app = await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        controls.push(
          slots.register(sidebarFooter, {
            kind: "disclosure",
            id: "usage",
            label: "Usage",
            icon: "ChartColumn",
            component: () => null,
          }),
        );
        slots.register(sidebarFooter, {
          kind: "action",
          id: "details",
          label: "Details",
          icon: "Settings",
          onActivate(input) {
            seen(input);
            input.openPluginDetails();
          },
        });
      },
    }),
  );
  const [usage, details] = app.experimentalSidebarFooterItems;
  expect(usage?.kind).toBe("disclosure");
  if (details?.kind !== "action") throw new Error("Expected a footer action");
  const runtime = usage!.runtime;
  const controlsForUsage = controls[0]!;
  controlsForUsage.open();
  const first = runtime.getSnapshot().command!;
  expect(first.kind).toBe("open");
  controlsForUsage.toggle();
  runtime.acknowledgeCommand(first.sequence);
  expect(runtime.getSnapshot().command?.kind).toBe("toggle");
  controlsForUsage.close();
  expect(runtime.getSnapshot().command?.kind).toBe("close");
  const input = { ...makeActionContext(), openPluginDetails: vi.fn() };
  await details.onActivate(input);
  expect(seen.mock.calls).toStrictEqual([
    [
      {
        panel: input.panel,
        openPluginDetails: input.openPluginDetails,
      },
    ],
  ]);
  expect(input.openPluginDetails).toHaveBeenCalledOnce();
});

it("uses the same IDs as legacy icon actions", () => {
  expect(() =>
    collect(
      definePlugin({
        runtime: "app",
        inject: ["slots", "legacy"],
        apply({ slots, legacy }) {
          legacy.slots.sidebarFooterAction({
            id: "usage",
            title: "Usage",
            icon: "Settings",
            run() {},
          });
          slots.register(sidebarFooter, {
            kind: "disclosure",
            id: "usage",
            label: "Usage",
            icon: "Settings",
            component: () => null,
          });
        },
      }),
    ),
  ).toThrow(/duplicate id "usage"/);
});
