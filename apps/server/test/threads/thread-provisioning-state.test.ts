import { describe, expect, it } from "vitest";
import {
  createEnvironment,
  createProject,
  createThread,
  noopNotifier,
  upsertHost,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { getThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import { requestThreadProvision } from "../../src/services/threads/thread-provisioning.js";
import { NotificationHub } from "../../src/ws/hub.js";
import { listenToThreadWrites } from "../../src/services/plugins/plugin-thread-writes.js";
import { assertPromptHistoryForTurnRequest } from "../helpers/prompt-history.js";
import { textInput } from "../helpers/prompt-input.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/source" },
  });
  const environment = createEnvironment(db, noopNotifier, {
    providerOwnsPath: false,
    hostId: host.id,
    projectId: project.id,
    status: "ready",
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    environmentId: environment.id,
    providerId: "codex",
    status: "starting",
  });
  const hub = new NotificationHub();
  return { db, environment, host, thread, hub };
}

describe("thread provisioning state", () => {
  it("stores provisioning progress in the durable thread startup context", () => {
    const { db, host, hub, thread } = setup();
    const input = textInput("start this workspace");
    const sent: unknown[] = [];
    listenToThreadWrites(db, {
      event: "messageSent",
      listener: (payload) => void sent.push(payload),
      onError: (error) => sent.push(error),
    });

    const { context, messageSequence } = requestThreadProvision(
      { db, hub },
      {
        senderUserId: null,
        originPluginId: null,
        author: { initiator: "user", senderThreadId: null },
        thread,
        environmentIntent: {
          type: "provider",
          environmentProviderId: "project-checkout",
          machine: { type: "existing", hostId: host.id },
          inputs: {},
          selectionResolved: true,
        },
        input,
        execution: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "full",
          source: "client/turn/requested",
        },
        fork: null,
        startedOnBehalfOf: null,
        titleProvided: true,
      },
    );

    expect(sent).toEqual([
      {
        threadId: thread.id,
        projectId: thread.projectId,
        parentThreadId: null,
        sequence: messageSequence,
        opening: true,
        initiator: "user",
        input,
        hostId: host.id,
      },
    ]);
    expect(context.state.provisioningId).toMatch(/^tpv_/);
    expect(context.state.environmentId).toBeNull();
    expect(context.state.environmentId).toBeNull();
    expect(context.state.provisionEventSequence).toBeNull();
    expect(context.state.workspaceReadyEventSequence).toBeNull();
    expect(getThreadProvisionContext(db, thread.id)).toEqual(context);
    assertPromptHistoryForTurnRequest({
      db,
      threadId: thread.id,
      scope: "project",
      input,
    });
  });
});
