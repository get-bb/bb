import type {
  ApprovalPendingInteractionPayload,
  PendingInteraction,
  UserQuestionPendingInteractionPayload,
} from "@bb/domain";
import { describe, expect, it } from "vitest";
import { buildChildThreadBlockerNotice } from "../../src/services/interactions/pending-interaction-parent-notice.js";
import { buildChildThreadNeedsAttentionInput } from "../../src/services/threads/child-thread-notifications.js";
import {
  createCommandApprovalPayload,
  createPermissionGrantApprovalPayload,
} from "../helpers/pending-interactions.js";

const providerBase = {
  id: "pint_abc",
  threadId: "thr_child",
  turnId: "turn_1",
  providerId: "claude-code",
  providerThreadId: "provider-thread",
  providerRequestId: "request-1",
  status: "pending",
  statusReason: null,
  createdAt: 1,
  resolvedAt: null,
  resolution: null,
} as const;

function questionInteraction(
  payload: UserQuestionPendingInteractionPayload,
): PendingInteraction {
  return { ...providerBase, payload };
}

function approvalInteraction(
  payload: ApprovalPendingInteractionPayload,
): PendingInteraction {
  return { ...providerBase, payload };
}

function renderNotice(interaction: PendingInteraction): string {
  const [input] = buildChildThreadNeedsAttentionInput({
    blockerNotice: buildChildThreadBlockerNotice(interaction),
    childThread: { id: "thr_child", projectId: "proj_1", title: "Child" },
  });
  if (!input || input.type !== "text") throw new Error("Expected text input");
  return input.text;
}

describe("child thread needs-attention notice", () => {
  it("lists question ids and option values with the answer command for a user question", () => {
    const text = renderNotice(
      questionInteraction({
        kind: "user_question",
        questions: [
          {
            id: "toolu_1:question-1",
            prompt: "Which color?",
            multiSelect: false,
            allowFreeText: false,
            required: true,
            options: [
              { value: "toolu_1:question-1:option-1", label: "red" },
              { value: "toolu_1:question-1:option-2", label: "blue" },
            ],
          },
          {
            id: "notes",
            prompt: "Anything else?",
            multiSelect: false,
            allowFreeText: true,
            required: false,
          },
        ],
      }),
    );

    expect(text).toBe(
      [
        "[bb system]",
        "",
        "@thread:thr_child needs help.",
        "Blocked on a user question (interaction pint_abc):",
        "1. Which color?",
        "   Question id: toolu_1:question-1",
        "   Option values (labels in parentheses):",
        "   - toolu_1:question-1:option-1 (red)",
        "   - toolu_1:question-1:option-2 (blue)",
        "   Select one option. Free text not allowed.",
        "2. Anything else?",
        "   Question id: notes",
        "   Free text allowed (`--text notes=<text>`). Optional.",
        "",
        "Its turn is paused until this question is answered. A message sent to the thread will not reach it: bb holds the message and delivers it as a new turn only after the question is answered. If existing context answers the question, answer it yourself, selecting options by value, not label:",
        "`bb thread interactions answer pint_abc thr_child --choice toolu_1:question-1=<option value> --text notes=<text>`",
        'SDK: `threads.interactions.resolve({ threadId: "thr_child", interactionId: "pint_abc", resolution: { kind: "user_answer", answers: { "toolu_1:question-1": { selected: ["<option value>"] }, "notes": { selected: [], freeText: "<text>" } } } })`',
        "Otherwise, ask the user for the missing decision; they can also answer it in bb.",
      ].join("\n"),
    );
  });

  it("quotes question ids and option values that are not shell-safe", () => {
    const text = renderNotice(
      questionInteraction({
        kind: "user_question",
        questions: [
          {
            id: "pick one",
            prompt: "Pick",
            multiSelect: true,
            allowFreeText: true,
            required: true,
            options: [{ value: "it's fine", label: "Fine" }],
          },
        ],
      }),
    );

    expect(text).toContain("   Question id: 'pick one'");
    expect(text).toContain(`   - 'it'\\''s fine' (Fine)`);
    expect(text).toContain(
      "   Select one or more options (repeat --choice). Free text allowed (`--text 'pick one'=<text>`).",
    );
    expect(text).toContain(
      "bb thread interactions answer pint_abc thr_child --choice 'pick one'=<option value>",
    );
    expect(text).toContain(
      `"pick one": { selected: ["<option value>"], freeText: "<optional text>" }`,
    );
  });

  it("tells the parent to ask the user before deciding an approval", () => {
    const text = renderNotice(
      approvalInteraction(createCommandApprovalPayload()),
    );

    expect(text).toBe(
      [
        "[bb system]",
        "",
        "@thread:thr_child needs help.",
        "Blocked on a command approval (interaction pint_abc):",
        "Command: git push",
        "Cwd: /tmp/project",
        "",
        "Its turn is paused until this request is approved or denied. A message sent to the thread will not reach it: bb holds the message until the request is decided. Ask the user to decide; they can approve or deny it in bb. Decide it yourself only if the user has delegated this decision to you:",
        "`bb thread interactions approve pint_abc thr_child`",
        "`bb thread interactions deny pint_abc thr_child`",
        'SDK: `threads.interactions.resolve({ threadId: "thr_child", interactionId: "pint_abc", resolution: {"decision":"allow_once","grantedPermissions":null} })`, or to deny: `threads.interactions.resolve({ threadId: "thr_child", interactionId: "pint_abc", resolution: {"decision":"deny"} })`',
      ].join("\n"),
    );
  });

  it("uses the grant command for a permission grant", () => {
    const text = renderNotice(
      approvalInteraction(createPermissionGrantApprovalPayload()),
    );

    expect(text).toContain(
      "Blocked on a permission grant (interaction pint_abc):",
    );
    expect(text).toContain(
      "bb thread interactions grant pint_abc thr_child --scope turn",
    );
    expect(text).toContain("bb thread interactions deny pint_abc thr_child");
  });

  it("points a provider's plugin request at respond and says the turn is paused", () => {
    const text = renderNotice({
      ...providerBase,
      payload: {
        kind: "provider-codex/request-user-input",
        title: "Choose a branch",
        data: {},
      },
    });

    expect(text).toContain(
      "Blocked on a provider-codex request (interaction pint_abc): Choose a branch",
    );
    expect(text).toContain("A message sent to the thread will not reach it");
    expect(text).toContain(
      "Read the request with `bb thread interactions show pint_abc thr_child`.",
    );
    expect(text).toContain(
      "bb thread interactions respond pint_abc thr_child --value '<json>'",
    );
    expect(text).toContain(
      'SDK: `threads.interactions.respond({ threadId: "thr_child", interactionId: "pint_abc", value: <json> })`',
    );
  });

  it("does not claim a plugin form pauses the turn", () => {
    const text = renderNotice({
      id: "pint_abc",
      threadId: "thr_child",
      turnId: null,
      origin: { kind: "plugin", pluginId: "deploy", rendererId: "form" },
      status: "pending",
      statusReason: null,
      createdAt: 1,
      resolvedAt: null,
      payload: { kind: "plugin", title: "Pick a target", data: {} },
      resolution: null,
    });

    expect(text).toContain(
      "Waiting on a deploy form (interaction pint_abc): Pick a target",
    );
    expect(text).toContain(
      "The plugin is waiting for this form to be answered.",
    );
    expect(text).not.toContain("will not reach it");
    expect(text).toContain(
      "bb thread interactions respond pint_abc thr_child --value '<json>'",
    );
  });
});
