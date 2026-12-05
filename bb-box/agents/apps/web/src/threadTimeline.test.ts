// agents: the timeline's rows made from a thread's own state (threadTimeline.ts). Each case's
// snapshots are the rows its projection made (`projectThread`'s turn items, as the timeline drew
// them, field for field) and the list it showed, taken while that was still made; it was deleted
// with step 2.3.
import {
  aliasOf,
  createIdAliases,
  threadRunsOfAliases,
  type IdAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  MessagePart,
  QueuedInput,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { createMessageItems, PAST_ORDINALS } from "./threadTimeline";
import { cancelledRuns, createTimelineList } from "./threadTimelineList";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const UPLOAD = `u${"a".repeat(32)}`;
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const user = (
  id: string,
  s: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: `say ${id}` }],
  status: "done",
  createdAt: at(s),
  ...extra,
});
const reply = (
  id: string,
  s: number,
  parts: MessagePart[],
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role: "assistant",
  parts,
  status: "done",
  createdAt: at(s),
  endedAt: at(s + 2),
  ...extra,
});
const text = (words: string): MessagePart => ({ type: "text", text: words });
const thinking = (words: string): MessagePart => ({
  type: "thinking",
  text: words,
});
const tool = (id: string, s: number, name = "bash"): MessagePart => ({
  type: "tool",
  toolCallId: id,
  name,
  args: { command: "ls" },
  status: "done",
  startedAt: at(s),
  ...(name === "bash" ? { endedAt: at(s + 1) } : {}),
});

let calls = 0;
const call = (
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): MessagePart =>
  ({
    type: "tool",
    toolCallId: `call_${(calls += 1)}`,
    name,
    args,
    status: "done",
    startedAt: at(2),
    ...(extra.status === "pending" ? {} : { endedAt: at(3) }),
    ...extra,
  }) as MessagePart;

const stateOf = (messages: ChatMessage[], extra: Partial<ThreadState> = {}) =>
  ({
    messages,
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
    ...extra,
  }) as unknown as ThreadState;
const summary = {
  id: "thr_1",
  createdAt: T0,
  updatedAt: T0,
  model: "echo/echo-1",
  thinking: "medium",
  title: "t",
  parentId: null,
} as never;

const queued = (
  id: string,
  mode: "steer" | "followUp",
  s: number,
  position = 0,
): QueuedInput => ({
  id,
  mode,
  text: `queued ${id}`,
  createdAt: at(s),
  position,
  ...(mode === "steer"
    ? {
        files: [
          { id: UPLOAD, name: "notes.txt", mimeType: "text/plain", size: 12 },
        ],
      }
    : {}),
});

function both(state: ThreadState, aliases: IdAliases = createIdAliases()) {
  const runs = threadRunsOfAliases(state, summary, aliases);
  const make = createMessageItems();
  const own = make({
    threadId: "thr_1",
    createdAt: T0,
    state,
    runs,
    idOf: (id) => aliasOf(aliases, id),
    answered: new Map(aliases.answered),
  });
  return { own, make, runs };
}

const CASES: Record<string, () => { state: ThreadState; aliases?: IdAliases }> =
  {
    "a question and its answer": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [thinking("hm"), text("hello")]),
      ]),
    }),
    "a reply with tool calls between its words": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [
          text("first"),
          tool("c1", 3),
          thinking("then"),
          text("done"),
        ]),
      ]),
    }),
    "a reply being written": () => ({
      state: stateOf(
        [
          user("u1", 1),
          reply("a1", 2, [thinking("hm"), text("partial")], {
            status: "streaming",
          }),
        ],
        { busy: true },
      ),
    }),
    "a reply known by its live id": () => {
      const aliases = createIdAliases();
      aliases.messages.set("entry_a1", "live:7");
      return {
        state: stateOf([user("u1", 1), reply("entry_a1", 2, [text("hello")])]),
        aliases,
      };
    },
    "a stopped and a failed reply": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [text("half")], { status: "aborted" }),
        user("u2", 10),
        reply("a2", 11, [text("oops")], { status: "error", error: "boom" }),
      ]),
    }),
    "pictures, files, a sender and where": () => ({
      state: stateOf([
        user("u1", 1, {
          parts: [
            text("look"),
            { type: "image", mimeType: "image/png", data: PNG },
            text("and this"),
            { type: "image", mimeType: "image/jpeg", data: PNG },
          ],
          files: [
            {
              id: UPLOAD,
              name: "report.pdf",
              mimeType: "application/pdf",
              size: 2048,
            },
            { id: "not-an-upload", name: "x", mimeType: "text/plain", size: 1 },
          ],
          thread: { id: "thr_parent", name: "Parent" },
          where: { machine: "bee", path: "/home/x" },
        } as Partial<ChatMessage>),
        reply("a1", 2, [text("seen")]),
      ]),
    }),
    "a steer and a queued message during a run": () => {
      const aliases = createIdAliases();
      const state = stateOf(
        [
          user("u1", 1),
          reply("a1", 2, [text("working")], { status: "streaming" }),
        ],
        {
          busy: true,
          queued: [queued("s1", "steer", 3), queued("q1", "followUp", 4, 1)],
        },
      );
      return { state, aliases };
    },
    "a reply that woke by itself, and a notice": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [text("started")]),
        {
          id: "n1",
          role: "notice",
          parts: [text("Command finished"), thinking("noted")],
          status: "done",
          createdAt: at(20),
        },
        reply("a2", 21, [text("it finished")], { wake: true }),
      ]),
    }),
    "plans: a to-do list, one replaced, and proposed ones from before plan mode was cut":
      () => ({
        state: stateOf(
          [
            user("u1", 1),
            reply("a1", 2, [
              tool("todo0", 2, "todo"),
              tool("plan1", 3, "plan"),
              text("here is the plan"),
              tool("todo1", 4, "todo"),
            ]),
            user("u2", 10),
            reply("a2", 11, [tool("plan2", 12, "plan"), text("revised")], {
              status: "aborted",
            }),
          ],
          {
            plans: [
              {
                id: "p1",
                kind: "proposed",
                toolCallId: "plan1",
                messageId: "a1",
                markdown: "# Plan\n- one",
                status: "superseded",
              },
              {
                id: "t1",
                kind: "todo",
                toolCallId: "todo1",
                messageId: "a1",
                steps: [{ id: "s1", text: "one", status: "completed" }],
                explanation: "why",
              },
              {
                id: "p2",
                kind: "proposed",
                toolCallId: "plan2",
                messageId: "a2",
                markdown: "# Plan 2",
                status: "active",
              },
            ],
          } as never,
        ),
      }),
    "tool calls of every kind": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [
          call(
            "bash",
            { command: "ls" },
            { output: "a\nb", details: { exitCode: 0 } },
          ),
          call(
            "bash",
            { command: "seq 1 9000" },
            { output: "9\n".repeat(20_000) },
          ),
          call(
            "bash",
            { command: "exit 3" },
            { status: "error", output: "", details: { exitCode: 3 } },
          ),
          call("write", { path: "a.ts", content: "x" }),
          call(
            "edit",
            { file_path: "b.ts", oldText: "x", newText: "y" },
            { details: { diff: "-x\n+y" } },
          ),
          call("edit", {}),
          call("grep", { pattern: "TODO" }),
          call("find", { query: "*.ts" }),
          call("glob", {}),
          call("web_search", { q: "pricing" }),
          call("web_search", {}),
          call("read", { path: "README.md" }, { output: "hi" }),
          call("ls", {}),
          call("memory", { action: "list" }),
          call("my_plugin_tool", { a: 1 }, { output: "x".repeat(40_000) }),
          call(" ", {}),
          call("todo", { steps: [] }, { status: "error", output: "refused" }),
          call(
            "visual",
            { title: "Chart", html: "<p>hi</p>", height: 300 },
            {
              details: {
                visual: { id: "vis_abcdefghij", title: "Chart", height: 300 },
              },
            },
          ),
          call(
            "visual",
            { title: "Bad" },
            { details: { visual: { id: "nope" } } },
          ),
          call("visual", { title: "Failed" }, { status: "error" }),
          call("bash", {}, { output: "" }),
          text("done"),
        ]),
      ]),
    }),
    "calls cut short: running, stopped, failed": () => ({
      state: stateOf(
        [
          user("u1", 1),
          reply(
            "a1",
            2,
            [call("bash", { command: "a" }, { status: "pending" }), text("x")],
            {
              status: "aborted",
            },
          ),
          user("u2", 10),
          reply(
            "a2",
            11,
            [
              call("bash", { command: "b" }, { status: "pending" }),
              call(
                "bash",
                { command: "c" },
                { status: "error", aborted: true },
              ),
              text("y"),
            ],
            { status: "error", error: "boom" },
          ),
          user("u3", 20),
          reply(
            "a3",
            21,
            [call("bash", { command: "d" }, { status: "pending" })],
            {
              status: "streaming",
            },
          ),
        ],
        { busy: true },
      ),
    }),
    "sub-threads: started, reported, given more to do": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [
          call(
            "subthread",
            { action: "start", title: "Count files", task: "count them" },
            {
              output: "Started sub-thread thr_c1, Count files.",
              details: { childId: "thr_c1", model: "echo/echo-1" },
            },
          ),
          call(
            "subthread",
            { action: "start", task: "the other" },
            { output: "Started sub-thread thr_c2, x" },
          ),
          call(
            "subthread",
            { action: "start", task: "no child" },
            { output: "?" },
          ),
          text("started"),
        ]),
        {
          id: "n1",
          role: "notice",
          parts: [
            {
              type: "row",
              kind: "subthreads.reported",
              title: "Count files reported",
              status: "done",
              data: {
                childId: "thr_c1",
                outcome: "reported",
                text: "12 files",
                at: at(35),
              },
            },
            {
              type: "row",
              kind: "subthreads.reported",
              title: " ",
              data: { childId: "thr_c2", outcome: "stopped" },
            },
          ],
          status: "done",
          createdAt: at(30),
        } as ChatMessage,
        reply("a2", 31, [
          call(
            "subthread",
            { action: "message", id: "thr_c2", task: "more" },
            { output: "Sent." },
          ),
          text("ok"),
        ]),
      ]),
    }),
    "notices and plugins' rows": () => ({
      state: stateOf([
        user("u1", 1),
        reply("a1", 2, [text("working")]),
        {
          id: "n1",
          role: "notice",
          parts: [
            { type: "notice", kind: "error", text: "The provider failed" },
            { type: "notice", kind: "reset", text: "Context started over" },
            { type: "notice", kind: "compaction", text: " " },
            {
              type: "row",
              kind: "schedules.ran",
              title: "Door check",
              detail: "Scheduled task",
              fields: [
                { label: "Report", value: "Closes." },
                { label: "Empty", value: " " },
              ],
            },
            {
              type: "row",
              kind: "computers.starting",
              title: "Starting",
              status: "pending",
            },
            {
              type: "row",
              kind: "computers.failed",
              title: "",
              status: "error",
            },
            {
              type: "row",
              kind: "subthreads.reported",
              title: "Someone else's",
              data: { childId: "thr_unknown", outcome: "failed" },
            },
            {
              type: "row",
              kind: "approvals.answered",
              title: "Ada allowed",
              data: { title: "bash: ls", detail: "in /tmp", decision: "allow" },
            },
            {
              type: "row",
              kind: "approvals.answered",
              title: " ",
              data: { title: "Run rm", decision: "deny" },
            },
            {
              type: "row",
              kind: "ask.answered",
              title: "Ada answered",
              data: { question: "Which?", answer: "This one" },
            },
            {
              type: "row",
              kind: "ask.answered",
              title: "Skipped",
              data: { question: "" },
            },
            { type: "image", mimeType: "image/png", data: PNG },
          ],
          status: "done",
          createdAt: at(20),
          errorClass: "provider_error",
        } as ChatMessage,
        reply("a2", 21, [text("failed")], {
          status: "error",
          error: "429 rate limited  ",
          errorClass: "usage_limit",
        }),
        user("u2", 25),
        reply("a2b", 26, [text("failed early")], {
          status: "error",
          error: "first",
        }),
        reply("a2c", 27, [text("then fine")]),
        user("u2b", 28),
        reply("a2d", 29, [text("failed quietly")], { status: "error" }),
        user("u3", 30),
        reply("a3", 31, [text("stopped")], { status: "aborted", error: " " }),
      ]),
    }),
    "requests waiting: approvals, questions, credentials, secrets, a sub-thread's":
      () => ({
        state: stateOf(
          [
            user("u1", 1),
            reply("a1", 2, [text("asking")]),
            user("u2", 10),
            reply("a2", 11, [text("more")], { status: "streaming" }),
          ],
          {
            busy: true,
            requests: [
              {
                id: "r_blank",
                plugin: "approvals",
                kind: "approval",
                title: "",
                createdAt: at(3),
              },
              {
                id: "r_creds2",
                plugin: "credentials",
                kind: "credentials",
                title: " ",
                data: { items: [{ id: "c1", name: "npm" }, { id: "c2" }] },
                createdAt: at(12),
              },
              {
                id: "r_pick",
                plugin: "ask",
                kind: "question",
                title: "Pick one",
                actions: [{ id: "x", label: "X" }],
                createdAt: at(12),
              },
              {
                id: "r_early",
                plugin: "approvals",
                kind: "approval",
                title: "Before anything",
                createdAt: at(0),
              },
              {
                id: "r_bash",
                plugin: "approvals",
                kind: "approval",
                title: "Run ls",
                detail: "in /tmp",
                data: { name: "bash", args: { command: "ls" } },
                actions: [
                  { id: "allow", label: "Allow", tone: "primary" },
                  { id: "always", label: "Always allow" },
                  { id: "deny", label: "Deny", tone: "danger" },
                ],
                createdAt: at(3),
              },
              {
                id: "r_ask",
                plugin: "ask",
                kind: "question",
                title: "Which one?",
                detail: "Pick",
                data: { allowOther: true },
                actions: [
                  { id: "a", label: "A" },
                  { id: "b", label: "" },
                  { id: "skip", label: "Skip" },
                ],
                createdAt: at(3),
              },
              {
                id: "r_open",
                plugin: "ask",
                kind: "question",
                title: " ",
                createdAt: at(4),
              },
              {
                id: "r_creds",
                plugin: "credentials",
                kind: "credentials",
                title: "Use stored credentials?",
                data: {
                  items: [
                    { id: "c1", name: "npm", kind: "variable", label: "token" },
                    { id: "c2", name: "aws", kind: "file", scope: "workspace" },
                  ],
                },
                createdAt: at(4),
              },
              {
                id: "r_secret",
                plugin: "secrets",
                kind: "secret",
                title: "Need a key",
                data: {
                  fields: [
                    { name: "API_KEY", description: "the key" },
                    { name: "bad name" },
                  ],
                  purpose: " to deploy ",
                  file: ".env",
                  keep: true,
                },
                createdAt: at(5),
              },
              {
                id: "r_child",
                plugin: "approvals",
                kind: "approval",
                title: "Child wants",
                threadId: "thr_c1",
                from: "Count files",
                createdAt: at(6),
              },
              {
                id: "r_install",
                plugin: "plugins",
                kind: "install",
                title: "Install x?",
                detail: " ",
                actions: [{ id: "ok", label: "OK" }],
                createdAt: at(6),
              },
            ],
          } as never,
        ),
      }),
    "requests answered while the page watched": () => {
      const aliases = createIdAliases();
      const request = (
        id: string,
        kind: string,
        title: string,
        s: number,
        plugin = "approvals",
      ) => ({
        id,
        plugin,
        kind,
        title,
        createdAt: at(s),
      });
      const answer = (
        req: ReturnType<typeof request>,
        s: number,
        decision?: "accept" | "decline" | "cancel",
      ) =>
        aliases.answered.set(req.id, {
          request: req,
          at: at(s),
          ...(decision === undefined ? {} : { decision }),
        });
      // Said by the plugin's rows once they are there.
      answer(request("r1", "approval", "Run ls", 3), 4, "accept");
      answer(request("r2", "approval", "Run ls", 5), 6, "accept");
      answer(request("r3", "question", "Which?", 7), 8);
      // No row yet: the request's own row, answered.
      answer(request("r4", "approval", "Run pwd", 9), 10, "decline");
      answer(request("r5", "secret", "Key", 9, "secrets"), 11, "accept");
      answer(request("r6", "secret", "Key 2", 9, "secrets"), 11, "decline");
      answer(request("r7", "secret", "Key 3", 9, "secrets"), 11);
      answer(request("r8", "question", "Free", 12, "ask"), 13, "cancel");
      aliases.answered.set("r11", {
        request: {
          id: "r11",
          plugin: "ask",
          kind: "question",
          title: "Colour?",
          createdAt: at(12),
        },
        at: at(13),
        decision: "accept",
        answers: { answer: "Red" },
      });
      aliases.answered.set("r12", {
        request: {
          id: "r12",
          plugin: "ask",
          kind: "question",
          title: "Said no?",
          createdAt: at(3),
        },
        at: at(4),
        decision: "accept",
        answers: { answer: "Blue" },
      });
      aliases.answered.set("r13", {
        request: {
          id: "r13",
          plugin: "credentials",
          kind: "credentials",
          title: "Which?",
          data: {
            items: [
              { id: "c1", name: "a" },
              { id: "c2", name: "b" },
            ],
          },
          createdAt: at(12),
        },
        at: at(13),
        decision: "accept",
        answers: { answer: ["c1"] },
      });
      // Said by a secret row with its id.
      answer(request("r9", "secret", "Key 4", 12, "secrets"), 13, "accept");
      // Waiting again: not answered.
      answer(request("r10", "approval", "Again", 12), 13, "accept");
      const row = (
        kind: string,
        title: string,
        data: Record<string, unknown>,
      ): MessagePart => ({ type: "row", kind, title, data }) as MessagePart;
      return {
        aliases,
        state: stateOf(
          [
            user("u1", 1),
            reply("a1", 2, [
              row("approvals.answered", "Ada allowed", {
                title: "Run ls",
                decision: "allow",
              }),
              text("next"),
              row("approvals.answered", "Ada allowed", {
                title: "Run ls",
                decision: "allow",
              }),
              row("ask.answered", "Ada answered", {
                question: "Which?",
                answer: "B",
              }),
              row("secrets.answered", "Saved", {
                requestId: "r9",
                names: ["API_KEY", "bad name"],
                saved: true,
                machine: "bee",
              }),
              row("secrets.answered", "", { names: [], file: " " }),
              row("approvals.answered", "Ada allowed", {
                title: "Again",
                decision: "allow",
              }),
              row("ask.answered", "Ada skipped", { question: "Said no?" }),
              text("done"),
            ]),
          ],
          {
            requests: [
              {
                id: "r10",
                plugin: "approvals",
                kind: "approval",
                title: "Again",
                createdAt: at(12),
              },
            ],
          } as never,
        ),
      };
    },
    "a thread with a past": () => ({
      state: stateOf([
        {
          id: "c1",
          role: "notice",
          parts: [{ type: "notice", kind: "compaction", text: "Summary" }],
          status: "done",
          createdAt: at(90),
        },
        user("u5", 100),
        reply("a5", 101, [text("later")]),
      ]),
    }),
  };

describe("createMessageItems", () => {
  for (const [name, make] of Object.entries(CASES)) {
    it(`makes the projection's message rows: ${name}`, () => {
      const { state, aliases } = make();
      const { own, runs } = both(state, aliases);
      // Every row, field for field.
      const all = Array.from({ length: own.places }, (_, place) =>
        own.at(place),
      ).flat();
      expect(all.length).toBeGreaterThan(0);
      expect(all).toMatchSnapshot();
      // The list of the rows shown, in order.
      const rows = createTimelineList()(
        { own, cancelled: cancelledRuns(runs) },
        undefined,
        [],
      );
      expect(rows).toMatchSnapshot();
    });
  }

  it("covers what the cases are about", () => {
    const own = (name: string) =>
      both(CASES[name]!().state, CASES[name]!().aliases).own;
    const steer = own("a steer and a queued message during a run").get(
      "s1",
    ) as never as {
      inputIntent: string;
      attachments: unknown[];
    };
    expect(steer.inputIntent).toBe("steer");
    expect(steer.attachments).toHaveLength(1);
    const sent = own("pictures, files, a sender and where").get(
      "u1",
    ) as never as {
      attachments: { type: string }[];
      senderThreadId: string;
    };
    expect(sent.attachments.map((one) => one.type)).toEqual([
      "image",
      "image",
      "file",
    ]);
    expect(sent.senderThreadId).toBe("thr_parent");
    expect(own("a reply known by its live id").get("live:7:0")?.type).toBe(
      "assistant_message",
    );
    expect(own("a thread with a past").get("u5")!.ordinal).toBeGreaterThan(
      PAST_ORDINALS,
    );
    expect(own("a reply being written").get("a1:1")!.status).toBe("running");
    const planned = own(
      "plans: a to-do list, one replaced, and proposed ones from before plan mode was cut",
    );
    // A proposed plan's call is a tool call like any other now: no card.
    expect(["a1:1", "a1:3", "a2:0"].map((id) => planned.get(id)?.type)).toEqual(
      ["dynamic_tool", "todo_list", "dynamic_tool"],
    );
    expect(planned.get("a1:0")).toBeUndefined();
    const tools = own("tool calls of every kind");
    expect(
      Array.from({ length: 20 }, (_, index) => tools.get(`a1:${index}`)?.type),
    ).toEqual([
      "command_execution",
      "command_execution",
      "command_execution",
      "file_change",
      "file_change",
      "file_change",
      "file_search",
      "file_search",
      "file_search",
      "web_search",
      "web_search",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
      "dynamic_tool",
    ]);
    expect(tools.get("a1:1")).toMatchObject({ outputOmitted: true });
    expect(tools.get("a1:17")).toMatchObject({ toolName: "html_render" });
    const cut = own("calls cut short: running, stopped, failed");
    expect(
      ["a1:0", "a2:0", "a2:1", "a3:0"].map((id) => cut.get(id)?.status),
    ).toEqual(["interrupted", "cancelled", "interrupted", "pending"]);
    const subs = own("sub-threads: started, reported, given more to do");
    expect(["a1:0", "a1:1", "a1:2"].map((id) => subs.get(id)?.type)).toEqual([
      "subagent",
      "subagent",
      "dynamic_tool",
    ]);
    expect(subs.get("a1:0")).toMatchObject({
      status: "completed",
      result: "12 files",
    });
    expect(subs.get("a1:1")).toMatchObject({ status: "running" });
    expect(subs.get("n1:0")).toMatchObject({
      type: "notification",
      outcome: "completed",
    });
    expect(subs.get("n1:1")).toMatchObject({
      type: "notification",
      outcome: "cancelled",
    });
    const notices = own("notices and plugins' rows");
    expect(
      [
        "n1:0",
        "n1:2",
        "n1:3",
        "n1:6",
        "n1:7",
        "n1:9",
        "a2:error",
        "a3:interrupt",
      ].map((id) => notices.get(id)?.type),
    ).toEqual([
      "error",
      "compaction",
      "system_notice",
      "system_notice",
      "approval_request",
      "user_input_request",
      "error",
      "run_interrupt_result",
    ]);
    // A reply that failed in a run that went on is no error of its run's.
    expect(notices.get("a2b:error")).toBeUndefined();
    expect(notices.get("a2d:error")).toMatchObject({
      failure: { message: "The run failed." },
    });
    const waiting = own(
      "requests waiting: approvals, questions, credentials, secrets, a sub-thread's",
    );
    expect(
      ["r_bash", "r_ask", "r_creds", "r_secret", "r_child"].map(
        (id) => waiting.get(`request:${id}`)?.type,
      ),
    ).toEqual([
      "approval_request",
      "user_input_request",
      "user_input_request",
      "secret_request",
      "approval_request",
    ]);
    expect(waiting.get("request:r_child")).toMatchObject({
      prompt: expect.stringContaining('Asked by the sub-agent "Count files".'),
    });
    expect(waiting.get("request:r_bash")?.runId).toBe("run:u1");
    const answered = own("requests answered while the page watched");
    expect(answered.get("request:r1")).toMatchObject({
      ordinal: 2 * 10_000 + 0,
    });
    expect(answered.get("request:r2")).toMatchObject({
      ordinal: 2 * 10_000 + 2,
    });
    expect(answered.get("request:r4")).toMatchObject({ status: "cancelled" });
    expect(answered.get("request:r9")).toMatchObject({
      secretStatus: "saved",
      ordinal: 20_004,
    });
    expect(answered.get("request:r10")).toMatchObject({ status: "waiting" });
    expect(answered.get("a1:6")).toMatchObject({ requestId: "a1:6" });
    // A question this person answered says the answers, where its row does not.
    expect(answered.get("request:r11")).toMatchObject({
      status: "completed",
      questionAnswer: { answers: { answer: "Red" } },
    });
    expect(answered.get("request:r12")).toMatchObject({
      ordinal: 20_007,
      questionAnswer: { answers: { answer: "Blue" } },
    });
    expect(answered.get("request:r13")).toMatchObject({
      questionAnswer: { answers: { answer: ["c1"] } },
    });
  });

  it("keeps the rows of what did not change, and the list when nothing did", () => {
    const first = stateOf(
      [user("u1", 1), reply("a1", 2, [text("hello")], { status: "streaming" })],
      {
        busy: true,
      },
    );
    const { make, runs } = both(first);
    const chat = {
      threadId: "thr_1",
      createdAt: T0,
      state: first,
      runs,
      idOf: (id: string) => id,
      answered: new Map(),
    };
    const before = make(chat);
    expect(make(chat)).toBe(before);
    const firstRow = before.get("a1:0");
    expect(make({ ...chat, runs: { ...runs } }).get("a1:0")).toBe(firstRow);
    const grown = stateOf(
      [
        first.messages[0]!,
        reply("a1", 2, [text("hello there")], { status: "streaming" }),
      ],
      { busy: true },
    );
    const after = make({ ...chat, state: grown });
    expect(after).not.toBe(before);
    expect(after.get("u1")).toBe(before.get("u1"));
    expect(after.get("a1:0")).not.toBe(firstRow);
  });

  it("draws no Run interrupted for a cut reply the busy thread is taking up again, and does once it is over", () => {
    // A backend that stopped mid-reply comes back saying the reply as aborted, while the
    // thread is busy taking it up again where it was.
    const cut = reply("a1", 2, [text("half")], { status: "aborted" });
    const takingUp = stateOf([user("u1", 1), cut], { busy: true });
    expect(both(takingUp).own.get("a1:interrupt")).toBeUndefined();
    // Stopped, and nothing takes it up: it was interrupted.
    expect(
      both(stateOf([user("u1", 1), cut])).own.get("a1:interrupt"),
    ).toMatchObject({
      type: "run_interrupt_result",
    });
    // An earlier stopped reply keeps its divider while a later run is at work.
    const later = stateOf([user("u1", 1), cut, user("u2", 10)], { busy: true });
    expect(both(later).own.get("a1:interrupt")).toMatchObject({
      type: "run_interrupt_result",
    });
  });

  it("makes a sub-thread's card again when its word comes back, and no other row", () => {
    const started = reply("a1", 2, [
      call(
        "subthread",
        { action: "start", title: "Count" },
        { details: { childId: "thr_c1" } },
      ),
      text("started"),
    ]);
    const first = stateOf([
      user("u1", 1),
      started,
      user("u2", 10),
      reply("a2", 11, [text("hi")]),
    ]);
    const { make, runs } = both(first);
    const chat = {
      threadId: "thr_1",
      createdAt: T0,
      state: first,
      runs,
      idOf: (id: string) => id,
      answered: new Map(),
    };
    const before = make(chat);
    const card = before.get("a1:0");
    expect(card).toMatchObject({ type: "subagent", status: "running" });
    const reported = stateOf([
      ...first.messages,
      {
        id: "n1",
        role: "notice",
        parts: [
          {
            type: "row",
            kind: "subthreads.reported",
            title: "Count reported",
            status: "done",
            data: { childId: "thr_c1", outcome: "reported", text: "3" },
          },
        ],
        status: "done",
        createdAt: at(30),
      } as ChatMessage,
    ]);
    const after = make({ ...chat, state: reported, runs: both(reported).runs });
    expect(after.get("a1:0")).toMatchObject({
      type: "subagent",
      status: "completed",
      result: "3",
    });
    expect(after.get("a1:1")).not.toBe(before.get("a1:1"));
    expect(after.get("a2:0")).toBe(before.get("a2:0"));
    expect(after.get("u2")).toBe(before.get("u2"));
  });

  it("makes a request's row again when it is answered, and keeps the other rows", () => {
    const request = {
      id: "r1",
      plugin: "approvals",
      kind: "approval",
      title: "Run ls",
      createdAt: at(3),
    };
    const first = stateOf([user("u1", 1), reply("a1", 2, [text("asking")])], {
      requests: [request],
    } as never);
    const { make, runs } = both(first);
    const chat = {
      threadId: "thr_1",
      createdAt: T0,
      state: first,
      runs,
      idOf: (id: string) => id,
      answered: new Map(),
    };
    const before = make(chat);
    const waiting = before.get("request:r1");
    expect(waiting).toMatchObject({
      type: "approval_request",
      status: "waiting",
    });
    expect(make({ ...chat, runs: { ...runs } }).get("request:r1")).toBe(
      waiting,
    );
    const answeredState = stateOf(first.messages, { requests: [] } as never);
    const answered = new Map([
      ["r1", { request, at: at(4), decision: "accept" as const }],
    ]);
    const after = make({ ...chat, state: answeredState, answered });
    expect(after.get("request:r1")).toMatchObject({ status: "completed" });
    expect(after.get("a1:0")).toBe(before.get("a1:0"));
    expect(after.get("u1")).toBe(before.get("u1"));
    // The plugin's row says it once it is there, in the row's place.
    const said = stateOf(
      [
        first.messages[0]!,
        first.messages[1]!,
        reply("a2", 5, [
          {
            type: "row",
            kind: "approvals.answered",
            title: "Ada allowed",
            data: { title: "Run ls" },
          } as MessagePart,
        ]),
      ],
      { requests: [] } as never,
    );
    const rowSays = make({
      ...chat,
      state: said,
      runs: both(said).runs,
      answered,
    });
    expect(rowSays.get("request:r1")).toMatchObject({
      ordinal: 30_000,
      status: "completed",
    });
    expect(rowSays.get("a1:0")).toBe(before.get("a1:0"));
  });

  it("keeps the timeline's rows that did not change", () => {
    const state = stateOf(
      [user("u1", 1), reply("a1", 2, [text("hello")], { status: "streaming" })],
      {
        busy: true,
      },
    );
    const { own, make, runs } = both(state);
    const listOf = createTimelineList();
    const cancelled = cancelledRuns(runs);
    const first = listOf({ own, cancelled }, undefined, []);
    expect(listOf({ own, cancelled }, undefined, [])).toBe(first);
    const grown = stateOf(
      [
        state.messages[0]!,
        reply("a1", 2, [text("hello there")], { status: "streaming" }),
      ],
      { busy: true },
    );
    const next = listOf(
      {
        own: make({
          threadId: "thr_1",
          createdAt: T0,
          state: grown,
          runs,
          idOf: (id) => id,
          answered: new Map(),
        }),
        cancelled,
      },
      undefined,
      [],
    );
    expect(next).not.toBe(first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
  });
});
