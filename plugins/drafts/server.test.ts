import {
  createFakePluginHost,
  makeMessageDispatchHookContext,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { makeQueueEntry } from "@get-bb/plugin/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import plugin from "./server.js";

async function setup() {
  const fake = createFakePluginHost({ pluginId: "drafts" });
  onTestFinished(() => fake.harness.dispose());
  await startPlugin(plugin, { bb: fake.bb });
  const hook = fake.harness.registrations.hooks["message.dispatch"];
  if (hook === null) throw new Error("message.dispatch was not registered");
  return hook;
}

describe("draft dispatch gate", () => {
  it("waits for a submission tagged as a draft by this plugin", async () => {
    const hook = await setup();
    expect(
      hook(
        makeMessageDispatchHookContext({
          experimental_submission: {
            pluginId: "drafts",
            data: { kind: "draft" },
          },
        }),
      ),
    ).toEqual({ action: "wait", reason: "Draft" });
  });

  it("does not claim submissions from other plugins", async () => {
    const hook = await setup();
    expect(
      hook(
        makeMessageDispatchHookContext({
          experimental_submission: {
            pluginId: "other-plugin",
            data: { kind: "draft" },
          },
        }),
      ),
    ).toEqual({ action: "proceed" });
  });

  it("continues waiting from its queued-message wait", async () => {
    const hook = await setup();
    expect(
      hook(
        makeMessageDispatchHookContext({
          queuedMessages: [
            makeQueueEntry({
              waitingOn: {
                kind: "plugin",
                pluginId: "drafts",
                reason: "Draft",
              },
            }),
          ],
        }),
      ),
    ).toEqual({ action: "wait", reason: "Draft" });
  });

  it("preserves grouped delivery when only a later message is a draft", async () => {
    const hook = await setup();
    expect(
      hook(
        makeMessageDispatchHookContext({
          queuedMessages: [
            makeQueueEntry({ id: "first", waitingOn: null }),
            makeQueueEntry({
              id: "draft",
              waitingOn: {
                kind: "plugin",
                pluginId: "drafts",
                reason: "Draft",
              },
            }),
          ],
        }),
      ),
    ).toEqual({ action: "proceed" });
  });
});
