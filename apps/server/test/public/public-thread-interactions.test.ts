import {
  Interactions,
  InteractionForms,
  type InputForm,
} from "@get-bb/plugin/interactions";
import { installServiceReader } from "../helpers/service-reader.js";
import { createQueuedThreadMessage, listQueuedThreadMessages } from "@bb/db";
import {
  turnScope,
  USER_QUESTION_MAX_FREE_TEXT_LENGTH,
  USER_QUESTION_MAX_SELECTED,
} from "@bb/domain";
import type { PendingInteractionCreate } from "@bb/domain";
import type {
  PendingInteractionResolution,
  UserQuestionPendingInteractionPayload,
} from "@bb/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDeps } from "../../src/types.js";
import type { PendingInteractionLifecycle } from "../../src/services/interactions/pending-interactions.js";
import { readJson } from "../helpers/json.js";
import {
  listQueuedCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  createAllowForSessionResolution,
  createAllowOnceResolution,
  createCommandApprovalPayload,
  createDenyResolution,
  createFileChangeApprovalPayload,
  createPermissionGrantApprovalPayload,
  createUserQuestionPayload,
  createUserAnswerResolution,
} from "../helpers/pending-interactions.js";
import {
  seedEnvironment,
  seedHostSession,
  seedThreadFixture,
  seedProjectWithSource,
  seedSession,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, startTestServer } from "../helpers/test-app.js";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";

function registerPendingInteraction(
  deps: Pick<AppDeps, "db" | "hub">,
  lifecycle: PendingInteractionLifecycle,
  interaction: PendingInteractionCreate,
) {
  seedTurnStarted(deps, {
    threadId: interaction.threadId,
    turnId: interaction.turnId,
    providerThreadId: interaction.providerThreadId,
  });
  return lifecycle.registerPendingInteraction({
    interaction,
  });
}

interface InvalidUserQuestionResolutionCase {
  createPayload: () => UserQuestionPendingInteractionPayload;
  expectedMessage: string;
  id: string;
  name: string;
  resolution: PendingInteractionResolution;
}

const invalidUserQuestionResolutionCases: InvalidUserQuestionResolutionCase[] =
  [
    {
      id: "wrong-kind",
      name: "wrong resolution kind",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        decision: "deny",
      },
      expectedMessage:
        "Approval resolutions can only resolve approval interactions",
    },
    {
      id: "unknown-question",
      name: "unknown question id",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "missing-question": {
            selected: ["staging"],
          },
          "question-1": {
            selected: ["staging"],
          },
        },
      },
      expectedMessage: "Answer references unknown question 'missing-question'",
    },
    {
      id: "missing-answer",
      name: "missing answer",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {},
      },
      expectedMessage: "Missing answer for question 'question-1'",
    },
    {
      id: "duplicate-selections",
      name: "duplicate selections",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: ["staging", "staging"],
          },
        },
      },
      expectedMessage:
        "Answer for question 'question-1' contains duplicate selections",
    },
    {
      id: "single-select-multiple",
      name: "multiple selections for single-select",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: ["staging", "production"],
          },
        },
      },
      expectedMessage: "Question 'question-1' accepts only one selected option",
    },
    {
      id: "unavailable-option",
      name: "unavailable selected option",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: ["qa"],
          },
        },
      },
      expectedMessage:
        "Answer for question 'question-1' selected an unavailable option",
    },
    {
      id: "more-selections-than-options",
      name: "more selections than available options",
      createPayload: () =>
        createUserQuestionPayload({
          multiSelect: true,
        }),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: ["staging", "production", "qa"],
          },
        },
      },
      expectedMessage:
        "Answer for question 'question-1' selects more options than are available",
    },
    {
      id: "too-many-selections",
      name: "too many selections",
      createPayload: () =>
        createUserQuestionPayload({
          multiSelect: true,
        }),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: Array.from(
              { length: USER_QUESTION_MAX_SELECTED + 1 },
              (_, index) => `option-${index}`,
            ),
          },
        },
      },
      expectedMessage: `User question selected choices cannot exceed ${USER_QUESTION_MAX_SELECTED}`,
    },
    {
      id: "free-text-disallowed",
      name: "free text disallowed",
      createPayload: () => createUserQuestionPayload({ allowFreeText: false }),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: ["staging"],
            freeText: "Use staging first.",
          },
        },
      },
      expectedMessage:
        "Question 'question-1' does not accept free-text answers",
    },
    {
      id: "empty-answer",
      name: "empty answer",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: [],
          },
        },
      },
      expectedMessage:
        "Question 'question-1' must include a selected option or free-text answer",
    },
    {
      id: "blank-free-text",
      name: "blank free text",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: [],
            freeText: "   ",
          },
        },
      },
      expectedMessage: "User question free text cannot be blank",
    },
    {
      id: "oversized-free-text",
      name: "oversized free text",
      createPayload: () => createUserQuestionPayload(),
      resolution: {
        kind: "user_answer",
        answers: {
          "question-1": {
            selected: [],
            freeText: "x".repeat(USER_QUESTION_MAX_FREE_TEXT_LENGTH + 1),
          },
        },
      },
      expectedMessage: `User question free text cannot exceed ${USER_QUESTION_MAX_FREE_TEXT_LENGTH} characters`,
    },
  ];

describe("public thread interaction routes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("binds interaction decisions to an active plugin, the correct thread and one queued resolution", async () => {
    const server = await startTestServer();
    try {
      const { thread, project, environment, session } = seedThreadFixture(
        server,
        { session: { id: "thread-decisions" } },
      );
      const other = seedThread(server.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const service = server.pluginService;
      service.bindSdk({ baseUrl: server.baseUrl });
      const owner = "thread-decisions";
      const { client, refused } = await installServiceReader(
        server,
        owner,
        Interactions,
        (api) => api.list(thread.id),
      );
      expect(refused).toContain("active plugin");
      const old = service.getApi(owner)?.sdk.threads.interactions;
      if (!old) throw Error("Missing V1 reader");
      const threadId = thread.id;
      const register = (
        name: string,
        payload: PendingInteractionCreate["payload"],
      ) => {
        const row = registerPendingInteraction(
          server.deps,
          server.deps.pendingInteractions,
          {
            threadId,
            providerId: "codex",
            providerThreadId: "test-thread",
            turnId: "turn-" + name,
            providerRequestId: "request-" + name,
            payload,
          },
        );
        if (row.outcome === "rejected") throw Error(row.reason);
        return row.interaction.id;
      };
      const question = register("question", createUserQuestionPayload());
      const target = { threadId, interactionId: question };
      const list = await client.list(threadId);
      expect(list).toEqual(await old.list({ threadId }));
      expect(list).toMatchObject([
        { id: question, payload: { kind: "user_question" } },
      ]);
      expect(await client.get(threadId, question)).toEqual(
        await old.get(target),
      );
      await expect(client.get(other.id, question)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        client.list(threadId, AbortSignal.abort()),
      ).rejects.toThrow();
      await expect(
        client.get(threadId, question, AbortSignal.abort()),
      ).rejects.toThrow();
      const answer = createUserAnswerResolution();
      await expect(
        client.resolve(other.id, question, answer),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        client.resolve(
          threadId,
          question,
          createUserAnswerResolution({ selected: ["not-listed"] }),
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        Reflect.apply(client.resolve, null, [
          threadId,
          question,
          { ...answer, decision: "deny" },
        ]),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.resolve, null, [threadId, question, answer, {}]),
      ).rejects.toThrow();
      expect((await old.get(target)).status).toBe("pending");
      const resolving = await client.resolve(threadId, question, answer);
      expect(resolving).toMatchObject({
        status: "resolving",
        resolution: answer,
      });
      expect(await old.resolve({ ...target, resolution: answer })).toEqual(
        resolving,
      );
      await expect(
        client.resolve(
          threadId,
          question,
          createUserAnswerResolution({ selected: ["production"] }),
        ),
      ).rejects.toMatchObject({ status: 409 });
      async function finish(id: string) {
        const queued = await waitForQueuedCommand(
          server,
          ({ command }) =>
            command.type === "interactive.resolve" &&
            command.interactionId === id,
        );
        expect(
          listQueuedCommands(server, "interactive.resolve").filter(
            (item) =>
              item.type === "interactive.resolve" && item.interactionId === id,
          ),
        ).toHaveLength(1);
        expect(queued.row.sessionId).toBe(session.id);
        expect(
          (await reportQueuedCommandSuccess(server, queued, {})).status,
        ).toBe(200);
        expect(await client.list(threadId)).toEqual([]);
      }
      await finish(question);
      const approval = register("file", createFileChangeApprovalPayload());
      await expect(
        client.resolve(threadId, approval, createAllowForSessionResolution()),
      ).rejects.toMatchObject({ status: 400 });
      expect(
        await client.resolve(threadId, approval, { decision: "deny" }),
      ).toMatchObject({
        status: "resolving",
        resolution: { decision: "deny" },
      });
      await finish(approval);
      const extension = register("extension", {
        kind: "thread-decisions/review",
        title: "Check",
        data: { item: 5 },
      });
      expect(
        await client.respond(threadId, extension, { checked: true }),
      ).toMatchObject({
        status: "resolving",
        resolution: { kind: "request_answer", value: { checked: true } },
      });
      await finish(extension);
      await service.setEnabled(owner, false);
      expect(() =>
        client.resolve(threadId, approval, { decision: "deny" }),
      ).toThrow();
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("keeps form authors separate from respondents and releases pending requests with their owner", async () => {
    const server = await startTestServer();
    try {
      const { thread } = seedThreadFixture(server, {
        session: { id: "thread-forms" },
      });
      const service = server.pluginService;
      service.bindSdk({ baseUrl: server.baseUrl });
      const owner = "form-reader",
        threadId = thread.id;
      const describe = vi.fn((value: unknown) => ({
        title: "Saved",
        payload: { confirmed: value !== null },
      }));
      const form: InputForm = {
        title: "Choose",
        rendererId: "selection",
        payload: { item: 1 },
        presentation: { label: { pending: "Picking", completed: "Picked" } },
        describeSubmission: describe,
      };
      const {
        client: forms,
        refused,
        scoped,
      } = await installServiceReader(server, owner, InteractionForms, (api) =>
        api.request(threadId, { ...form, timeoutMs: 5 }),
      );
      expect(refused).toContain("active plugin");
      const { client: reader } = await installServiceReader(
        server,
        "form-responder",
        Interactions,
        (api) => api.list(threadId),
      );
      expect(Reflect.get(forms, "respond")).toBeUndefined();
      expect(Reflect.get(reader, "request")).toBeUndefined();
      const old = service.getApi(owner);
      if (!old) throw Error("Missing original client");
      const current = async () => {
        const rows = await reader.list(threadId);
        expect(rows).toMatchObject([
          {
            origin: {
              kind: "plugin",
              pluginId: owner,
              rendererId: "selection",
            },
            payload: {
              kind: "plugin",
              title: "Choose",
              data: { item: 1 },
              presentation: {
                label: { pending: "Picking", completed: "Picked" },
              },
            },
          },
        ]);
        return rows[0]!.id;
      };
      await expect(
        forms.request(threadId, { ...form, rendererId: "not allowed" }),
      ).rejects.toThrow();
      await expect(
        forms.request(threadId, { ...form, payload: "x".repeat(65537) }),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(forms.request, null, [
          threadId,
          { ...form, threadId: "other" },
        ]),
      ).rejects.toThrow();
      const cancelled = { outcome: "cancelled", reason: "request-aborted" };
      expect(await forms.request(threadId, form, AbortSignal.abort())).toEqual(
        cancelled,
      );
      expect(await reader.list(threadId)).toEqual([]);
      const value = { selection: 42 };
      const first = forms.request(threadId, form);
      const id = await current();
      await expect(
        Reflect.apply(reader.respond, null, [threadId, id, new Date()]),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(reader.resolve, null, [
          threadId,
          id,
          { kind: "plugin_submitted" },
        ]),
      ).rejects.toThrow();
      await expect(
        reader.respond(threadId, id, "x".repeat(65537)),
      ).rejects.toMatchObject({ status: 413 });
      expect(describe).not.toHaveBeenCalled();
      const result = await reader.respond(threadId, id, value);
      expect(await first).toEqual({ outcome: "submitted", value });
      expect(result).toMatchObject({
        status: "resolved",
        resolution: {
          kind: "plugin_submitted",
          description: { title: "Saved", payload: { confirmed: true } },
        },
      });
      await expect(reader.respond(threadId, id, value)).rejects.toMatchObject({
        status: 409,
      });
      expect(describe).toHaveBeenCalledExactlyOnceWith(value);
      const legacy = old.ui.requestInput({ threadId, ...form });
      const legacyId = await current();
      expect((await reader.cancel(threadId, legacyId)).status).toBe(
        "interrupted",
      );
      expect(await legacy).toEqual({ outcome: "cancelled", reason: "user" });
      const again = forms.request(threadId, form);
      await old.sdk.threads.interactions.cancel({
        threadId,
        interactionId: await current(),
      });
      expect(await again).toEqual(await legacy);
      const control = new AbortController();
      const interrupted = forms.request(threadId, form, control.signal);
      await current();
      control.abort();
      expect(await interrupted).toEqual(cancelled);
      expect(await forms.request(threadId, { ...form, timeoutMs: 20 })).toEqual(
        { outcome: "cancelled", reason: "timeout" },
      );
      const lifetime = new AbortController();
      const scopedReader = scoped(lifetime.signal);
      const lost = expect(
        scopedReader.request(threadId, form),
      ).rejects.toThrow();
      const scopedId = await current();
      lifetime.abort();
      await lost;
      expect(await reader.get(threadId, scopedId)).toMatchObject({
        status: "interrupted",
        statusReason: "request-aborted",
      });
      expect(() => scopedReader.request(threadId, form)).toThrow();
      const waiting = expect(forms.request(threadId, form)).rejects.toThrow();
      const last = await current();
      await service.setEnabled(owner, false);
      await waiting;
      expect(await reader.list(threadId)).toEqual([]);
      expect(await reader.get(threadId, last)).toMatchObject({
        status: "interrupted",
        statusReason: "plugin-disposed",
      });
      expect(() => forms.request(threadId, form)).toThrow();
      expect(describe).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("lists, gets, and resolves thread-owned interactions", async () => {
    await withTestHarness(async (harness) => {
      const { session, project, environment, thread } = seedThreadFixture(
        harness,
        {
          session: {
            id: "host-public-thread-interactions",
          },
        },
      );
      const otherThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-public-1",
          providerId: "codex",
          providerThreadId: "provider-thread-1",
          providerRequestId: "request-1",
          payload: createCommandApprovalPayload({
            itemId: "item-1",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${registered.reason}`,
        );
      }

      const listResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions`,
      );
      expect(listResponse.status).toBe(200);
      await expect(readJson(listResponse)).resolves.toMatchObject([
        {
          id: registered.interaction.id,
          threadId: thread.id,
          status: "pending",
          payload: {
            kind: "approval",
            subject: {
              kind: "command",
              command: "git push",
            },
          },
        },
      ]);

      const getResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${registered.interaction.id}`,
      );
      expect(getResponse.status).toBe(200);
      await expect(readJson(getResponse)).resolves.toMatchObject({
        id: registered.interaction.id,
        threadId: thread.id,
        status: "pending",
      });

      const invalidInteractionIdResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/not-an-interaction-id`,
      );
      expect(invalidInteractionIdResponse.status).toBe(400);
      await expect(readJson(invalidInteractionIdResponse)).resolves.toEqual({
        code: "invalid_request",
        message: "Invalid pending interaction id",
      });

      const wrongThreadResponse = await harness.app.request(
        `/api/v1/threads/${otherThread.id}/interactions/${registered.interaction.id}`,
      );
      expect(wrongThreadResponse.status).toBe(404);
      await expect(readJson(wrongThreadResponse)).resolves.toEqual({
        code: "invalid_request",
        message: "Pending interaction not found",
      });

      const resolveResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${registered.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(createAllowOnceResolution()),
        },
      );
      expect(resolveResponse.status).toBe(200);
      await expect(readJson(resolveResponse)).resolves.toMatchObject({
        id: registered.interaction.id,
        status: "resolving",
        resolution: createAllowOnceResolution(),
      });

      const duplicateResolveResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${registered.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(createAllowOnceResolution()),
        },
      );
      expect(duplicateResolveResponse.status).toBe(200);
      await expect(readJson(duplicateResolveResponse)).resolves.toMatchObject({
        id: registered.interaction.id,
        status: "resolving",
        resolution: createAllowOnceResolution(),
      });

      const conflictingResolveResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${registered.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(createDenyResolution()),
        },
      );
      expect(conflictingResolveResponse.status).toBe(409);
      await expect(readJson(conflictingResolveResponse)).resolves.toEqual({
        code: "invalid_request",
        message: `Pending interaction ${registered.interaction.id} is already resolving`,
      });

      const queuedResolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === registered.interaction.id,
      );
      expect(queuedResolve.row.sessionId).toBe(session.id);
      const commandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );
      expect(commandResultResponse.status).toBe(200);

      const postResolveListResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions`,
      );
      expect(postResolveListResponse.status).toBe(200);
      await expect(readJson(postResolveListResponse)).resolves.toEqual([]);
    });
  });

  it("rejects unavailable command decisions and malformed provider-specific resolutions", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-invalid-resolution",
        },
      });

      const commandApproval = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-invalid-command-resolution",
          providerId: "codex",
          providerThreadId: "provider-thread-invalid-command-resolution",
          providerRequestId: "request-invalid-command-resolution",
          payload: createCommandApprovalPayload({
            itemId: "item-invalid-command-resolution",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
            availableDecisions: ["allow_once", "deny"],
          }),
        },
      );
      if (commandApproval.outcome === "rejected") {
        throw new Error(
          `Expected command interaction registration to succeed: ${commandApproval.reason}`,
        );
      }

      const invalidCommandResolution = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${commandApproval.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(createAllowForSessionResolution()),
        },
      );
      expect(invalidCommandResolution.status).toBe(400);
      await expect(readJson(invalidCommandResolution)).resolves.toEqual({
        code: "invalid_request",
        message: `Approval decision 'allow_for_session' is not available for interaction ${commandApproval.interaction.id}`,
      });

      const malformedBodyResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${commandApproval.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            kind: "permission_request",
            decision: "allow",
          }),
        },
      );
      expect(malformedBodyResponse.status).toBe(400);
      await expect(readJson(malformedBodyResponse)).resolves.toEqual({
        code: "invalid_request",
        message:
          "Invalid discriminator value. Expected 'allow_once' | 'allow_for_session' | 'deny'",
      });

      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.interruptPendingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: commandApproval.interaction.id,
            reason: "Provider exited",
          },
        ),
      );

      const interruptedResolution = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${commandApproval.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            decision: "allow_once",
            grantedPermissions: null,
          }),
        },
      );
      expect(interruptedResolution.status).toBe(409);
      await expect(readJson(interruptedResolution)).resolves.toEqual({
        code: "invalid_request",
        message: `Pending interaction ${commandApproval.interaction.id} is already interrupted`,
      });
    });
  });

  it("resolves permission requests and rejects grants outside the requested scope", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-permission-resolution",
        },
      });

      const permissionRequest = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-permission-resolution",
          providerId: "codex",
          providerThreadId: "provider-thread-permission-resolution",
          providerRequestId: "request-permission-resolution",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-permission-resolution",
            reason: "Grant workspace access",
            toolName: null,
            permissions: {
              network: { enabled: true },
              fileSystem: {
                read: ["/tmp/project/README.md"],
                write: ["/tmp/project/notes.md"],
              },
            },
          }),
        },
      );
      if (permissionRequest.outcome === "rejected") {
        throw new Error(
          `Expected permission interaction registration to succeed: ${permissionRequest.reason}`,
        );
      }

      const grantResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${permissionRequest.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(
            createAllowForSessionResolution({
              network: { enabled: true },
              fileSystem: {
                read: ["/tmp/project/README.md"],
                write: [],
              },
            }),
          ),
        },
      );
      expect(grantResponse.status).toBe(200);
      await expect(readJson(grantResponse)).resolves.toMatchObject({
        id: permissionRequest.interaction.id,
        status: "resolving",
        resolution: createAllowForSessionResolution({
          network: { enabled: true },
          fileSystem: {
            read: ["/tmp/project/README.md"],
            write: [],
          },
        }),
      });
      const grantCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === permissionRequest.interaction.id,
      );
      const grantCommandResponse = await reportQueuedCommandSuccess(
        harness,
        grantCommand,
        {},
      );
      expect(grantCommandResponse.status).toBe(200);

      const deniedPermissionRequest = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-permission-resolution-denied",
          providerId: "codex",
          providerThreadId: "provider-thread-permission-resolution",
          providerRequestId: "request-permission-resolution-denied",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-permission-resolution-denied",
            reason: "Grant network access",
            toolName: null,
            permissions: {
              network: { enabled: true },
              fileSystem: null,
            },
          }),
        },
      );
      if (deniedPermissionRequest.outcome === "rejected") {
        throw new Error(
          `Expected permission interaction registration to succeed: ${deniedPermissionRequest.reason}`,
        );
      }

      const denyResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${deniedPermissionRequest.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify(createDenyResolution()),
        },
      );
      expect(denyResponse.status).toBe(200);
      await expect(readJson(denyResponse)).resolves.toMatchObject({
        id: deniedPermissionRequest.interaction.id,
        status: "resolving",
        resolution: createDenyResolution(),
      });
      const denyCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === deniedPermissionRequest.interaction.id,
      );
      const denyCommandResponse = await reportQueuedCommandSuccess(
        harness,
        denyCommand,
        {},
      );
      expect(denyCommandResponse.status).toBe(200);

      const invalidPermissionRequest = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-permission-resolution-invalid",
          providerId: "codex",
          providerThreadId: "provider-thread-permission-resolution",
          providerRequestId: "request-permission-resolution-invalid",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-permission-resolution-invalid",
            reason: "Grant workspace access",
            toolName: null,
            permissions: {
              network: null,
              fileSystem: {
                read: ["/tmp/project/README.md"],
                write: [],
              },
            },
          }),
        },
      );
      if (invalidPermissionRequest.outcome === "rejected") {
        throw new Error(
          `Expected permission interaction registration to succeed: ${invalidPermissionRequest.reason}`,
        );
      }

      const invalidGrantResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${invalidPermissionRequest.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            decision: "allow_once",
            grantedPermissions: {
              network: { enabled: true },
              fileSystem: {
                read: ["/tmp/project/README.md"],
                write: [],
              },
            },
          }),
        },
      );
      expect(invalidGrantResponse.status).toBe(400);
      await expect(readJson(invalidGrantResponse)).resolves.toEqual({
        code: "invalid_request",
        message:
          "Granted network permissions must be a subset of the requested permissions",
      });
    });
  });

  it("rejects provider-specific command approval amendment resolutions", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-amendment-resolution",
        },
      });

      const commandApproval = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-amendment-resolution",
          providerId: "codex",
          providerThreadId: "provider-thread-amendment-resolution",
          providerRequestId: "request-amendment-resolution",
          payload: createCommandApprovalPayload({
            itemId: "item-amendment-resolution",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
            availableDecisions: ["allow_once", "deny"],
          }),
        },
      );
      if (commandApproval.outcome === "rejected") {
        throw new Error(
          `Expected command interaction registration to succeed: ${commandApproval.reason}`,
        );
      }

      const resolveResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/interactions/${commandApproval.interaction.id}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            kind: "command_approval",
            decision: {
              kind: "accept_with_exec_policy_amendment",
              execPolicyAmendment: ["allow", "git", "push"],
            },
          }),
        },
      );
      expect(resolveResponse.status).toBe(400);
      await expect(readJson(resolveResponse)).resolves.toEqual({
        code: "invalid_request",
        message:
          "Invalid discriminator value. Expected 'allow_once' | 'allow_for_session' | 'deny'",
      });
    });
  });

  it.each(invalidUserQuestionResolutionCases)(
    "rejects invalid user-question resolutions: $name",
    async (testCase) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps, {
          id: `host-public-thread-question-${testCase.id}`,
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "claude-code",
        });

        const userQuestion = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: `turn-question-${testCase.id}`,
            providerId: "claude-code",
            providerThreadId: `provider-thread-question-${testCase.id}`,
            providerRequestId: `request-question-${testCase.id}`,
            payload: testCase.createPayload(),
          },
        );
        if (userQuestion.outcome === "rejected") {
          throw new Error(
            `Expected user-question interaction registration to succeed: ${userQuestion.reason}`,
          );
        }

        const resolveResponse = await harness.app.request(
          `/api/v1/threads/${thread.id}/interactions/${userQuestion.interaction.id}/resolve`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify(testCase.resolution),
          },
        );
        expect(resolveResponse.status).toBe(400);
        await expect(readJson(resolveResponse)).resolves.toEqual({
          code: "invalid_request",
          message: testCase.expectedMessage,
        });

        const getResponse = await harness.app.request(
          `/api/v1/threads/${thread.id}/interactions/${userQuestion.interaction.id}`,
        );
        expect(getResponse.status).toBe(200);
        await expect(readJson(getResponse)).resolves.toMatchObject({
          id: userQuestion.interaction.id,
          resolution: null,
          status: "pending",
        });
      });
    },
  );

  it.each([
    { name: "missing", description: "no answer", optionalAnswer: {} },
    {
      name: "empty",
      description: "an empty answer",
      optionalAnswer: { notes: { selected: [] } },
    },
  ])(
    "accepts $description only for an optional question",
    async ({ name, optionalAnswer }) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness, {
          session: { id: `host-public-thread-optional-${name}` },
        });
        const userQuestion = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: `turn-optional-${name}`,
            providerId: "codex",
            providerThreadId: `provider-thread-optional-${name}`,
            providerRequestId: `request-optional-${name}`,
            payload: {
              kind: "user_question",
              questions: [
                {
                  id: "target",
                  prompt: "Which target?",
                  multiSelect: false,
                  options: [{ value: "staging", label: "Staging" }],
                  allowFreeText: false,
                  required: true,
                },
                {
                  id: "notes",
                  prompt: "Anything else?",
                  multiSelect: false,
                  allowFreeText: true,
                  required: false,
                },
              ],
            },
          },
        );
        if (userQuestion.outcome === "rejected") {
          throw new Error(userQuestion.reason);
        }
        const resolve = (answers: Record<string, unknown>) =>
          harness.app.request(
            `/api/v1/threads/${thread.id}/interactions/${userQuestion.interaction.id}/resolve`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ kind: "user_answer", answers }),
            },
          );

        const missingRequired = await resolve(optionalAnswer);
        expect(missingRequired.status).toBe(400);
        await expect(readJson(missingRequired)).resolves.toEqual({
          code: "invalid_request",
          message: "Missing answer for question 'target'",
        });

        const answered = await resolve({
          target: { selected: ["staging"] },
          ...optionalAnswer,
        });
        expect(answered.status).toBe(200);
        await expect(readJson(answered)).resolves.toMatchObject({
          status: "resolving",
          resolution: {
            kind: "user_answer",
            answers: { target: { selected: ["staging"] }, ...optionalAnswer },
          },
        });
      });
    },
  );

  it("holds sends and rejects queued-message send while a thread awaits user interaction", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-public-thread-blocked-send",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/blocked-send-project",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-thread-blocked",
        threadId: thread.id,
      });
      const queuedMessage = createQueuedThreadMessage(harness.db, harness.hub, {
        senderUserId: null,
        threadId: thread.id,
        content: textInput("Queued message"),
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
        waitingOn: null,
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      });
      const pending = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-blocked-send",
          providerId: "codex",
          providerThreadId: "provider-thread-blocked",
          providerRequestId: "request-blocked",
          payload: createCommandApprovalPayload({
            itemId: "item-blocked",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
          }),
        },
      );
      if (pending.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${pending.reason}`,
        );
      }

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode: "auto",
            input: [{ type: "text", text: "Try to send" }],
          }),
        },
      );
      expect(sendResponse.status).toBe(200);
      await expect(readJson(sendResponse)).resolves.toMatchObject({
        ok: true,
        delivery: "queued",
        queuedMessage: {
          id: expect.any(String),
          waitingOn: { kind: "interaction" },
          sendAt: null,
        },
      });
      expect(
        listQueuedThreadMessages(harness.db, thread.id).filter(
          (row) => row.waitingOn !== null,
        ),
      ).toHaveLength(1);

      const startResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode: "start",
            input: [{ type: "text", text: "Try to start" }],
          }),
        },
      );
      expect(startResponse.status).toBe(409);
      await expect(readJson(startResponse)).resolves.toEqual({
        code: "awaiting_user_interaction",
        message:
          "Thread is awaiting user interaction. Resolve the pending interaction before sending another prompt.",
      });

      const queuedMessageSendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );
      expect(queuedMessageSendResponse.status).toBe(409);
      await expect(readJson(queuedMessageSendResponse)).resolves.toEqual({
        code: "awaiting_user_interaction",
        message:
          "Thread is awaiting user interaction. Resolve the pending interaction before sending another prompt.",
      });

      const activeThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: activeThread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-active-blocked",
      });
      const activeThreadPending = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: activeThread.id,
          turnId: "turn-active-blocked-send",
          providerId: "codex",
          providerThreadId: "provider-thread-active-blocked",
          providerRequestId: "request-active-blocked",
          payload: createCommandApprovalPayload({
            itemId: "item-active-blocked",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
          }),
        },
      );
      if (activeThreadPending.outcome === "rejected") {
        throw new Error(
          `Expected active interaction registration to succeed: ${activeThreadPending.reason}`,
        );
      }

      const activeSendResponse = await harness.app.request(
        `/api/v1/threads/${activeThread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode: "queue-if-active",
            input: [{ type: "text", text: "Try to queue while blocked" }],
          }),
        },
      );
      expect(activeSendResponse.status).toBe(200);
      await expect(readJson(activeSendResponse)).resolves.toMatchObject({
        ok: true,
        delivery: "queued",
        queuedMessage: {
          id: expect.any(String),
          waitingOn: { kind: "thread-busy" },
          sendAt: null,
        },
      });
      expect(
        listQueuedThreadMessages(harness.db, activeThread.id),
      ).toHaveLength(1);
    });
  });

  it("queues turn commands with the resolved permission mode", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-public-thread-permission-mode",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/permission-mode-project",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-permission-mode",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode: "queue-if-active",
            input: [{ type: "text", text: "Run the command" }],
          }),
        },
      );
      expect(response.status).toBe(200);

      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      if (queued.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit command");
      }
      expect(queued.command.options).toMatchObject({
        permissionMode: "full",
        permissionEscalation: null,
      });
    });
  });

  it("normalizes the writable alias in queued messages without accepting readonly", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-public-queued-permission-compatibility",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        providerId: "codex",
        status: "active",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-public-queued-permission-compatibility",
        threadId: thread.id,
      });

      const compatibleResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queue legacy writable alias" }],
            mode: "queue-if-active",
            permissionMode: "workspace-write",
          }),
        },
      );
      expect(compatibleResponse.status).toBe(200);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { permissionMode: "accept-edits" },
      ]);

      const readonlyResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "Do not widen readonly" }],
            mode: "queue-if-active",
            permissionMode: "readonly",
          }),
        },
      );
      expect(readonlyResponse.status).toBe(400);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
    });
  });

  it("rejects explicit send permission modes unsupported by the provider", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-public-thread-unsupported-permission-mode",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/unsupported-permission-mode-project",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "pi",
        status: "idle",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            mode: "auto",
            input: [{ type: "text", text: "Run the command" }],
            model: "openai/codex-mini",
            permissionMode: "workspace-write",
          }),
        },
      );

      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toEqual({
        code: "invalid_request",
        message: "Provider pi only supports full permission mode.",
      });
    });
  });

  it("keeps a pending interaction answerable across a host disconnect", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedThreadFixture(harness, {
        session: { id: "host-public-thread-interaction-disconnect" },
        thread: { status: "active" },
      });
      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-disconnect",
          providerId: "codex",
          providerThreadId: "provider-thread-disconnect",
          providerRequestId: "request-disconnect",
          payload: createFileChangeApprovalPayload({
            itemId: "item-disconnect",
            reason: "Approve file changes",
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(registered.reason);
      }
      const interactionUrl = `/api/v1/threads/${thread.id}/interactions/${registered.interaction.id}`;
      const resolve = () =>
        harness.app.request(`${interactionUrl}/resolve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createAllowOnceResolution()),
        });

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      vi.advanceTimersByTime(10 * 60_000);
      vi.useRealTimers();

      const offline = await resolve();
      expect(offline.status).toBe(502);
      await expect(readJson(offline)).resolves.toMatchObject({
        code: "host_unavailable",
      });
      const stillPending = await harness.app.request(interactionUrl);
      await expect(readJson(stillPending)).resolves.toMatchObject({
        status: "pending",
      });

      seedSession(harness.deps, host.id);
      const reconnected = await resolve();
      expect(reconnected.status).toBe(200);
      await expect(readJson(reconnected)).resolves.toMatchObject({
        status: "resolving",
      });
    });
  });

  it("projects pending-interaction lifecycle updates into the thread timeline", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-interaction-timeline",
        },
        thread: { status: "active" },
      });
      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "turn/started",
        providerThreadId: "provider-thread-timeline",
        scope: turnScope("turn-timeline"),
        data: {
          providerThreadId: "provider-thread-timeline",
        },
      });

      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-timeline",
          providerId: "codex",
          providerThreadId: "provider-thread-timeline",
          providerRequestId: "request-timeline",
          payload: createCommandApprovalPayload({
            itemId: "item-timeline",
            reason: "Approve command",
            command: "git push",
            cwd: "/tmp/project",
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${registered.reason}`,
        );
      }

      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: registered.interaction.id,
        resolution: createAllowOnceResolution(),
      });
      const queuedResolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === registered.interaction.id,
      );
      const commandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );
      expect(commandResultResponse.status).toBe(200);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      await expect(readJson(timelineResponse)).resolves.toEqual(
        expect.objectContaining({
          rows: expect.arrayContaining([
            expect.objectContaining({
              kind: "work",
              workKind: "command",
              callId: "item-timeline",
              command: "git push",
              cwd: "/tmp/project",
              status: "pending",
              approvalStatus: null,
            }),
          ]),
        }),
      );
    });
  });

  it("projects denied command approvals into target-specific timeline rows", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-interaction-denied-timeline",
        },
        thread: { status: "active" },
      });
      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "turn/started",
        providerThreadId: "provider-thread-denied-timeline",
        scope: turnScope("turn-denied-timeline"),
        data: {
          providerThreadId: "provider-thread-denied-timeline",
        },
      });

      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-denied-timeline",
          providerId: "codex",
          providerThreadId: "provider-thread-denied-timeline",
          providerRequestId: "request-denied-timeline",
          payload: createCommandApprovalPayload({
            itemId: "item-denied-timeline",
            reason: "Approve command",
            command: "rm -rf build",
            cwd: "/tmp/project",
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${registered.reason}`,
        );
      }

      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: registered.interaction.id,
        resolution: createDenyResolution(),
      });
      const queuedResolve = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "interactive.resolve" &&
          command.interactionId === registered.interaction.id,
      );
      const commandResultResponse = await reportQueuedCommandSuccess(
        harness,
        queuedResolve,
        {},
      );
      expect(commandResultResponse.status).toBe(200);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      await expect(readJson(timelineResponse)).resolves.toEqual(
        expect.objectContaining({
          rows: expect.arrayContaining([
            expect.objectContaining({
              kind: "work",
              workKind: "command",
              callId: "item-denied-timeline",
              command: "rm -rf build",
              cwd: "/tmp/project",
              status: "interrupted",
              approvalStatus: "denied",
            }),
          ]),
        }),
      );
    });
  });

  it("projects file-change approvals into item-specific timeline rows without diffs", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-interaction-file-timeline",
        },
        thread: { status: "active" },
      });
      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "turn/started",
        providerThreadId: "provider-thread-file-timeline",
        scope: turnScope("turn-file-timeline"),
        data: {
          providerThreadId: "provider-thread-file-timeline",
        },
      });

      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-file-timeline",
          providerId: "codex",
          providerThreadId: "provider-thread-file-timeline",
          providerRequestId: "request-file-timeline",
          payload: createFileChangeApprovalPayload({
            itemId: "item-file-timeline",
            reason: "Approve file edits",
            writeScope: "/tmp/project",
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${registered.reason}`,
        );
      }

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      await expect(readJson(timelineResponse)).resolves.toEqual(
        expect.objectContaining({
          rows: expect.arrayContaining([
            expect.objectContaining({
              kind: "work",
              workKind: "approval",
              approvalKind: "file-edit",
              interactionId: "item-file-timeline",
              lifecycle: "waiting",
              status: "pending",
            }),
          ]),
        }),
      );
    });
  });

  it("projects permission-grant approvals into typed lifecycle timeline rows", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-public-thread-interaction-permission-timeline",
        },
        thread: { status: "active" },
      });
      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "turn/started",
        providerThreadId: "provider-thread-permission-timeline",
        scope: turnScope("turn-permission-timeline"),
        data: {
          providerThreadId: "provider-thread-permission-timeline",
        },
      });

      const registered = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-permission-timeline",
          providerId: "codex",
          providerThreadId: "provider-thread-permission-timeline",
          providerRequestId: "request-permission-timeline",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-permission-timeline",
            reason: "Need network access",
            toolName: "Bash",
            permissions: {
              network: { enabled: true },
              fileSystem: null,
            },
          }),
        },
      );
      if (registered.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${registered.reason}`,
        );
      }

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      await expect(readJson(timelineResponse)).resolves.toEqual(
        expect.objectContaining({
          rows: expect.arrayContaining([
            expect.objectContaining({
              kind: "work",
              workKind: "approval",
              approvalKind: "permission-grant",
              lifecycle: "pending",
              status: "pending",
              grantScope: null,
              statusReason: null,
              target: {
                itemId: "item-permission-timeline",
                toolName: "Bash",
              },
            }),
          ]),
        }),
      );
    });
  });
});
