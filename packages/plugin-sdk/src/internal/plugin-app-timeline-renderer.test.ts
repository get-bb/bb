import { describe, expect, it } from "vitest";
import { collectPluginAppRegistrations } from "./plugin-app-collector.js";

const Body = () => null;
const OwnBody = () => null;
const ownsTool = (name: string) => name === "docs_search";

describe("experimental_timelineRenderer registration", () => {
  it("keeps ownsTool, and lets a plugin render its providers' tool rows and its own agent tool rows separately", () => {
    const captured = collectPluginAppRegistrations({
      __bbPluginApp: true,
      setup(app) {
        app.slots.experimental_timelineRenderer({
          kind: "tool",
          component: Body,
        });
        app.slots.experimental_timelineRenderer({
          kind: "tool",
          ownsTool,
          component: OwnBody,
        });
      },
    });
    expect(captured.timelineRenderers).toEqual([
      { kind: "tool", component: Body },
      { kind: "tool", ownsTool, component: OwnBody },
    ]);
  });

  it("rejects ownsTool on another kind, one that is not a function, and a second ownsTool registration", () => {
    const register =
      (...registrations: unknown[]) =>
      () =>
        collectPluginAppRegistrations({
          __bbPluginApp: true,
          setup(app) {
            for (const registration of registrations) {
              app.slots.experimental_timelineRenderer(
                // @ts-expect-error Exercise the JavaScript registration boundary.
                registration,
              );
            }
          },
        });
    expect(
      register({ kind: "docs/receipt", ownsTool, component: Body }),
    ).toThrow(/"ownsTool" is only for kind "tool"/u);
    expect(register({ kind: "tool", ownsTool: true, component: Body })).toThrow(
      /"ownsTool" must be a function/u,
    );
    expect(
      register(
        { kind: "tool", ownsTool, component: Body },
        { kind: "tool", ownsTool, component: OwnBody },
      ),
    ).toThrow(/slots\.experimental_timelineRenderer.*duplicate/iu);
  });
});
