import { describe, expect, it, vi } from "vitest";
import { attributeToVerifiedCaller } from "../../src/request-context.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import { listQueuedThreadMessages } from "../helpers/message-queue.js";

describe("caller attribution", () => {
  it("records a verified agent as the sender even when its request names another thread", async () => {
    await withTestHarness(async (harness) => {
      const {
        environment,
        project,
        thread: target,
      } = seedThreadFixture(harness, {
        session: { id: "host-caller-attribution" },
        environment: { path: "/tmp/host-caller-attribution" },
        thread: { status: "idle" },
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-caller-attribution",
        threadId: target.id,
      });
      const agent = seedThread(harness.deps, { projectId: project.id });
      const claimed = seedThread(harness.deps, { projectId: project.id });
      const warn = vi.spyOn(harness.deps.logger, "warn");
      const scheduleFrom = (headers: Record<string, string>) =>
        harness.app.request(`/api/v1/threads/${target.id}/send`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-bb-cli": "1",
            "x-bb-caller-thread": agent.id,
            ...headers,
          },
          body: JSON.stringify({
            input: textInput("From another thread"),
            mode: "steer-if-active",
            senderThreadId: claimed.id,
            sendAt: Date.now() + 60 * 60_000,
          }),
        });

      expect(
        (
          await scheduleFrom({
            "x-bb-caller-thread-token": harness.deps.threadTokens.issue(
              agent.id,
            ),
          })
        ).status,
      ).toBe(200);
      expect((await scheduleFrom({})).status).toBe(200);

      expect(
        listQueuedThreadMessages(harness.db, target.id).map(
          (message) => message.senderThreadId,
        ),
      ).toEqual([agent.id, claimed.id]);
      expect(warn).toHaveBeenCalledWith(
        {
          claimedSenderThreadId: claimed.id,
          source: { kind: "agent", threadId: agent.id },
        },
        "Request named a sender thread other than the verified caller",
      );
    });
  });

  it("keeps a verified plugin's own id when it names another plugin, and leaves other callers' claims alone", () => {
    const logger = { warn: vi.fn() };
    const claim = { senderThreadId: undefined, originPluginId: "automations" };

    expect(
      attributeToVerifiedCaller(
        logger,
        { kind: "plugin", pluginId: "side-chat" },
        claim,
      ),
    ).toEqual({ senderThreadId: undefined, originPluginId: "side-chat" });
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(
      attributeToVerifiedCaller(logger, { kind: "app", surface: "web" }, claim),
    ).toEqual(claim);
    expect(
      attributeToVerifiedCaller(
        logger,
        { kind: "cli", unverifiedThreadId: "thr_a" },
        { senderThreadId: "thr_b", originPluginId: undefined },
      ),
    ).toEqual({ senderThreadId: "thr_b", originPluginId: undefined });
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
