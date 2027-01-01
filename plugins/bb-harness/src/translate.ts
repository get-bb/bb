import {
  COMPACTION_PRESENTATION,
  type ThreadDelta,
} from "@get-bb/plugin/provider-bridge";
import type { AgentProfile } from "../contract.js";
import type { NestedCallsOfConversation } from "./nested-calls.js";
import { shownPicturesOf } from "./shown-pictures.js";

type DeltaOf<Kind extends ThreadDelta["kind"]> = Extract<
  ThreadDelta,
  { kind: Kind }
>;
export type ItemShape = DeltaOf<"item.open">["item"];
type ItemStatus = DeltaOf<"item.close">["status"];
type UsageBreakdown = DeltaOf<"usage">["total"];

export interface ToolCallView {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResultView {
  text: string;
  isError: boolean;
  details: unknown;
  durationMs: number | undefined;
  codes: readonly string[];
}

export interface ToolClose {
  item: ItemShape;
  status: ItemStatus;
  resultText?: string;
  exitCode?: number;
  aggregatedOutput?: string;
}

export const CUT_OFF_CODE = "cut_off";

const CUT_SHORT_CODES = new Set([
  CUT_OFF_CODE,
  "interrupted",
  "aborted",
  "abandoned",
  "restart_limit",
]);

export function toolEndStatus(
  result: ToolResultView,
): "completed" | "failed" | "interrupted" {
  if (result.codes.some((code) => CUT_SHORT_CODES.has(code))) {
    return "interrupted";
  }
  return result.isError ? "failed" : "completed";
}

type Presentation = NonNullable<DeltaOf<"item.open">["presentation"]>;

export interface ToolPresenter {
  liveOutput: "command" | "progress" | "none";
  presentation?(call: ToolCallView): Presentation;
  open(call: ToolCallView): ItemShape;
  close(call: ToolCallView, result: ToolResultView): ToolClose;
}

export interface TranscriptBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

export interface TranscriptUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
}

export interface TranscriptMessage {
  role: string;
  content?: unknown;
  stopReason?: string;
  errorMessage?: string;
  usage?: TranscriptUsage;
  toolCallId?: string;
  isError?: boolean;
  details?: unknown;
  durationMs?: number;
}

export interface ToolDiagnosticView {
  code?: string;
  severity?: string;
  message?: string;
}

export function withoutHarnessBlock(
  text: string,
  diagnostics: readonly ToolDiagnosticView[],
): string {
  if (diagnostics.length === 0) {
    return text;
  }
  const block = `<harness>\n${diagnostics
    .map((diagnostic) => `[${diagnostic.severity}] ${diagnostic.message}`)
    .join("\n")}\n</harness>`;
  if (!text.endsWith(block)) {
    return text;
  }
  const said = diagnostics.map((diagnostic) => diagnostic.message ?? "");
  return [text.slice(0, -block.length).trimEnd(), ...said]
    .filter((part) => part.length > 0)
    .join("\n");
}

export const AGENT_PROGRESS_ENTRY_KIND = "bb.agent-progress";
export const AGENT_ONLY_ENTRY_KIND = "bb.agent-only";
const BACKGROUND_PREFIXES = ["[bb system]\n", "[bb message from thread:"];

export function isForAgentOnly(
  input: readonly { type: string; text?: string; visibility?: string }[],
): boolean {
  return (
    input.length > 0 &&
    input.every(
      (part) =>
        part.visibility === "agent-only" ||
        (part.type === "text" &&
          BACKGROUND_PREFIXES.some((prefix) => part.text?.startsWith(prefix))),
    )
  );
}

export const STEER_ENTRY_KIND = "bb.steer";
export const NOTICE_ENTRY_KIND = "bb.notice";
export const NOTICE_REQUEST_PREFIX = "bb-notice:";
export const COMPACTION_ENTRY_KIND = "pi.compaction";

export function compactionOpened(): ThreadDelta {
  return {
    kind: "item.open",
    key: { channel: "compaction" },
    item: { type: "compaction" },
    presentation: COMPACTION_PRESENTATION,
  };
}

export function compactionClosed(status: ItemStatus): ThreadDelta {
  return {
    kind: "item.close",
    key: { channel: "compaction" },
    status,
    item: { type: "compaction" },
    presentation: COMPACTION_PRESENTATION,
  };
}

export interface SteerEntryData {
  requestId?: string;
  text?: string;
  agentOnly?: boolean;
}

export interface TranscriptEntry {
  id: number;
  kind: string;
  byTaskId?: number;
  model?: readonly TranscriptMessage[];
  data?: { diagnostics?: readonly ToolDiagnosticView[] } & SteerEntryData;
}

export interface WaitingInput {
  mode: string;
  entry?: { kind: string; data?: SteerEntryData };
}

export function steerRequestIdOf(
  entry: { kind: string; data?: SteerEntryData } | undefined,
): string | undefined {
  return entry?.kind === STEER_ENTRY_KIND &&
    typeof entry.data?.requestId === "string"
    ? entry.data.requestId
    : undefined;
}

export function joinedRequestIdOf(
  entry: { kind: string; data?: SteerEntryData } | undefined,
): string | undefined {
  return (entry?.kind === STEER_ENTRY_KIND ||
    entry?.kind === NOTICE_ENTRY_KIND) &&
    typeof entry.data?.requestId === "string"
    ? entry.data.requestId
    : undefined;
}

export interface LiveToolSlot {
  callId: string;
  name: string;
  status: string;
  output?: string;
}

export interface LiveNestedSlot extends LiveToolSlot {
  parentCallId: string;
  arguments?: Record<string, unknown>;
  summary?: { isError: boolean; durationMs?: number; error?: string };
}

export const BACKGROUND_CALL_STATUS = "background";
export const BACKGROUND_CALL_TEXT =
  "Still running: its script went on in the background.";

export interface NestedCallSummary {
  id: number;
  name: string;
  args: string;
  status: string;
  durationMs?: number;
  error?: string;
}

export interface RunView {
  entries: readonly TranscriptEntry[];
  live: {
    run?: { taskId: number };
    compactions?: readonly { taskId: number; blocking: boolean }[];
    generation?: { message?: TranscriptMessage };
    tools?: readonly LiveToolSlot[];
    nestedTools?: readonly LiveNestedSlot[];
    runFailure?: { reason: string; detail?: string };
  };
  usageByModel: Readonly<Record<string, TranscriptUsage>>;
  waiting?: readonly WaitingInput[];
}

export type RunOutcome =
  | { status: "completed"; answer?: number }
  | { status: "interrupted" }
  | { status: "failed"; message: string };

interface TextItem {
  kind: "text";
  channel: "agentMessage" | "reasoningText";
  emitted: string;
  closed: boolean;
}

interface ToolItem {
  kind: "tool";
  parentKey?: string;
  call: ToolCallView;
  presenter: ToolPresenter;
  output: string;
  progress: Set<string>;
  closed: boolean;
}

function presented(
  presenter: ToolPresenter,
  call: ToolCallView,
): {
  presentation?: Presentation;
} {
  return presenter.presentation === undefined
    ? {}
    : { presentation: presenter.presentation(call) };
}

export const DEFAULT_TOOL_PRESENTER: ToolPresenter = {
  liveOutput: "progress",
  open: (call) => ({ type: "tool", tool: call.name, args: call.arguments }),
  close: (call, result) => ({
    item: {
      type: "tool",
      tool: call.name,
      args: call.arguments,
      ...(result.isError ? { error: result.text } : { result: result.text }),
      ...(result.durationMs === undefined
        ? {}
        : { durationMs: result.durationMs }),
    },
    status: toolEndStatus(result),
    resultText: result.text,
  }),
};

function blocksOf(message: TranscriptMessage): TranscriptBlock[] {
  return Array.isArray(message.content)
    ? (message.content as TranscriptBlock[])
    : [];
}

export function messageText(message: TranscriptMessage): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  return blocksOf(message)
    .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
    .join("");
}

function toBreakdown(usage: TranscriptUsage): UsageBreakdown {
  return {
    totalTokens: usage.totalTokens,
    inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
    cachedInputTokens: usage.cacheRead,
    cacheReadInputTokens: usage.cacheRead,
    cacheWriteInputTokens: usage.cacheWrite,
    outputTokens: usage.output,
    reasoningOutputTokens: usage.reasoning ?? 0,
  };
}

function sumUsage(
  usageByModel: Readonly<Record<string, TranscriptUsage>>,
): TranscriptUsage {
  const total: TranscriptUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
  };
  for (const usage of Object.values(usageByModel)) {
    total.input += usage.input;
    total.output += usage.output;
    total.cacheRead += usage.cacheRead;
    total.cacheWrite += usage.cacheWrite;
    total.reasoning = (total.reasoning ?? 0) + (usage.reasoning ?? 0);
    total.totalTokens += usage.totalTokens;
  }
  return total;
}

export interface RunTranslatorArgs {
  delivery?: AgentProfile["delivery"];
  clientRequestId: string | null;
  contextWindow: number | null;
  presenterFor: (toolName: string) => ToolPresenter;
  startEntryId: number;
  nested?: NestedCallsOfConversation;
  warnings?: readonly { summary: string; details: string }[];
  providerInput?: string;
}

export function toolKey(callId: string): string {
  return `tool:${callId}`;
}

export function pictureKey(callId: string, index: number): string {
  return `picture:${callId}:${index}`;
}

function keyOf(key: string, item: TextItem | ToolItem) {
  return item.kind === "tool" && item.parentKey !== undefined
    ? { providerItemId: key, parentRef: item.parentKey }
    : { providerItemId: key };
}

function callsOf(details: unknown): NestedCallSummary[] {
  const calls =
    typeof details === "object" && details !== null
      ? (details as { calls?: unknown }).calls
      : undefined;
  return Array.isArray(calls) ? (calls as NestedCallSummary[]) : [];
}

function previewArguments(preview: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(preview);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export class RunTranslator {
  readonly #args: RunTranslatorArgs;
  readonly #items = new Map<string, TextItem | ToolItem>();
  readonly #aliases = new Map<string, string>();
  readonly #seenEntries = new Set<number>();
  readonly #acceptedSteers = new Set<string>();
  #opened = false;
  #finished = false;
  #compacting = false;
  #lastUpdate: string | undefined;
  #lastUsage: TranscriptUsage | null = null;

  constructor(args: RunTranslatorArgs) {
    this.#args = args;
  }

  get finished(): boolean {
    return this.#finished;
  }

  sync(view: RunView): ThreadDelta[] {
    if (this.#finished) {
      return [];
    }
    const out: ThreadDelta[] = [];
    this.#open(out);
    for (const entry of view.entries) {
      if (entry.id <= this.#args.startEntryId) {
        continue;
      }
      if (this.#seenEntries.has(entry.id)) {
        continue;
      }
      this.#seenEntries.add(entry.id);
      this.#entry(entry, view, out);
    }
    if (
      !this.#compacting &&
      view.live.compactions?.some((compaction) => compaction.blocking) === true
    ) {
      this.#compacting = true;
      out.push(compactionOpened());
    }
    const partial = view.live.generation?.message;
    const generationTask = view.live.run?.taskId;
    if (partial !== undefined && generationTask !== undefined) {
      this.#assistant(generationTask, partial, false, out);
    }
    for (const slot of view.live.tools ?? []) {
      this.#toolOutput(slot, out);
    }
    for (const slot of view.live.nestedTools ?? []) {
      this.#nestedSlot(slot, out);
    }
    return out;
  }

  finish(view: RunView, outcome: RunOutcome): ThreadDelta[] {
    if (this.#finished) {
      return [];
    }
    const out = this.sync(view);
    if (this.#args.delivery && outcome.status === "completed") {
      this.#deliver(view, outcome.answer, out);
    }
    for (const [key, item] of this.#items) {
      if (item.closed) {
        continue;
      }
      if (item.kind === "text") {
        this.#closeText(key, item, item.emitted, out);
        continue;
      }
      item.closed = true;
      out.push({
        kind: "item.close",
        key: keyOf(key, item),
        ...presented(item.presenter, item.call),
        ...item.presenter.close(item.call, {
          text:
            outcome.status === "interrupted"
              ? "Interrupted"
              : "The call did not finish",
          isError: true,
          details: null,
          durationMs: undefined,
          codes: [],
        }),
        status: outcome.status === "interrupted" ? "interrupted" : "failed",
      });
    }
    if (this.#compacting) {
      this.#compacting = false;
      out.push(
        compactionClosed(
          outcome.status === "interrupted" ? "interrupted" : "failed",
        ),
      );
    }
    for (const waiting of view.waiting ?? []) {
      this.#steer(steerRequestIdOf(waiting.entry), out);
    }
    if (this.#lastUsage !== null) {
      const last = toBreakdown(this.#lastUsage);
      out.push({
        kind: "usage",
        total: toBreakdown(sumUsage(view.usageByModel)),
        last,
        modelContextWindow: this.#args.contextWindow,
      });
      out.push({
        kind: "contextWindow",
        used: last.inputTokens + last.outputTokens,
        size: this.#args.contextWindow,
        estimated: false,
        attach: "currentOrLast",
      });
    }
    if (outcome.status === "failed") {
      out.push({ kind: "provider.error", message: outcome.message });
    }
    const lastEntry = view.entries.at(-1);
    out.push({
      kind: "turn.boundary",
      status: outcome.status,
      ...(lastEntry === undefined
        ? {}
        : { providerCheckpointId: String(lastEntry.id) }),
      ...(outcome.status === "failed"
        ? { error: { message: outcome.message } }
        : {}),
    });
    this.#finished = true;
    return out;
  }

  #open(out: ThreadDelta[]): void {
    if (this.#opened) {
      return;
    }
    this.#opened = true;
    if (this.#args.clientRequestId !== null) {
      out.push({
        kind: "input.accepted",
        clientRequestId: this.#args
          .clientRequestId as DeltaOf<"input.accepted">["clientRequestId"],
      });
    }
    out.push({ kind: "turn.open" });
    if (this.#args.providerInput !== undefined && !this.#args.delivery) {
      out.push({ kind: "input.provider", text: this.#args.providerInput });
    }
    for (const warning of this.#args.warnings ?? []) {
      out.push({ kind: "provider.warning", ...warning, vouchedTurn: true });
    }
  }

  #steer(requestId: string | undefined, out: ThreadDelta[]): void {
    if (requestId === undefined || this.#acceptedSteers.has(requestId)) {
      return;
    }
    this.#acceptedSteers.add(requestId);
    out.push({
      kind: "input.accepted",
      clientRequestId:
        requestId as DeltaOf<"input.accepted">["clientRequestId"],
    });
  }

  #entry(entry: TranscriptEntry, view: RunView, out: ThreadDelta[]): void {
    this.#steer(steerRequestIdOf(entry), out);
    if (entry.kind === STEER_ENTRY_KIND || entry.kind === NOTICE_ENTRY_KIND)
      this.#lastUpdate = undefined;
    if (
      entry.kind === AGENT_PROGRESS_ENTRY_KIND &&
      this.#args.delivery?.progress
    ) {
      const text = entry.data?.text;
      if (typeof text === "string" && text.trim()) {
        this.#lastUpdate = text.trim();
        this.#text(
          "message:progress:" + entry.id,
          "agentMessage",
          text,
          true,
          out,
        );
      }
      return;
    }
    if (entry.kind === NOTICE_ENTRY_KIND) {
      if (
        !this.#args.delivery &&
        typeof entry.data?.text === "string" &&
        entry.data.text !== ""
      ) {
        out.push({ kind: "input.provider", text: entry.data.text });
      }
      return;
    }
    if (entry.kind === COMPACTION_ENTRY_KIND) {
      if (this.#compacting) {
        this.#compacting = false;
        out.push(compactionClosed("completed"));
      }
      out.push({ kind: "context.compacted" });
      return;
    }
    const message = entry.model?.[0];
    if (message === undefined) {
      return;
    }
    if (entry.kind === "pi.assistant" && entry.byTaskId !== undefined) {
      const retried =
        message.stopReason === "aborted" &&
        (view.live.run?.taskId === entry.byTaskId ||
          view.entries.some(
            (later) =>
              later.id > entry.id &&
              later.kind === "pi.assistant" &&
              later.byTaskId === entry.byTaskId,
          ));
      this.#assistant(entry.byTaskId, message, !retried, out);
      if (message.usage !== undefined && message.stopReason !== "aborted") {
        this.#lastUsage = message.usage;
      }
      return;
    }
    if (entry.kind === "pi.tool-result" && message.toolCallId !== undefined) {
      this.#toolResult(
        message.toolCallId,
        message,
        entry.data?.diagnostics ?? [],
        out,
      );
    }
  }

  #deliver(
    view: RunView,
    answer: number | undefined,
    out: ThreadDelta[],
  ): void {
    const entry = view.entries.find(
      (e) => e.id === answer && e.kind === "pi.assistant",
    );
    const message = entry?.model?.[0];
    if (!message || entry?.byTaskId === undefined) return;
    const text = messageText(message);
    if (text.trim() === this.#lastUpdate) return;
    const quiet = this.#args.delivery?.quietResponse;
    if (
      quiet &&
      text.trim() === quiet &&
      view.entries.some(
        (e) =>
          e.id === this.#args.startEntryId && e.kind === AGENT_ONLY_ENTRY_KIND,
      ) &&
      !view.entries.some(
        (e) =>
          e.kind === STEER_ENTRY_KIND &&
          e.id > this.#args.startEntryId &&
          e.data?.agentOnly !== true,
      )
    )
      return;
    this.#text(
      "message:" + entry.byTaskId + ":final",
      "agentMessage",
      text,
      true,
      out,
    );
  }

  #assistant(
    generationTask: number,
    message: TranscriptMessage,
    settled: boolean,
    out: ThreadDelta[],
  ): void {
    const blocks = blocksOf(message);
    blocks.forEach((block, index) => {
      const complete = settled || index < blocks.length - 1;
      if (block.type === "text") {
        if (this.#args.delivery) {
          if (settled && message.stopReason === "toolUse")
            this.#text(
              "commentary:" + generationTask + ":" + index,
              "reasoningText",
              block.text ?? "",
              true,
              out,
            );
          return;
        }
        this.#text(
          `message:${generationTask}:${index}`,
          "agentMessage",
          block.text ?? "",
          complete,
          out,
        );
        return;
      }
      if (block.type === "thinking") {
        this.#text(
          `reasoning:${generationTask}:${index}`,
          "reasoningText",
          block.thinking ?? "",
          complete,
          out,
        );
        return;
      }
      if (
        block.type === "toolCall" &&
        settled &&
        message.stopReason !== "aborted" &&
        block.id !== undefined &&
        block.name !== undefined
      ) {
        this.#toolCall(
          {
            callId: block.id,
            name: block.name,
            arguments: block.arguments ?? {},
          },
          out,
        );
      }
    });
  }

  #text(
    baseKey: string,
    channel: TextItem["channel"],
    text: string,
    complete: boolean,
    out: ThreadDelta[],
  ): void {
    let key = this.#aliases.get(baseKey) ?? baseKey;
    let item = this.#items.get(key);
    if (item !== undefined && item.kind !== "text") {
      return;
    }
    const continues =
      item === undefined ||
      (!item.closed &&
        (text.startsWith(item.emitted) || item.emitted.startsWith(text))) ||
      (item.closed && item.emitted === text);
    if (!continues && item !== undefined) {
      if (!item.closed) {
        this.#closeText(key, item, item.emitted, out);
      }
      let suffix = 2;
      while (this.#items.has(`${baseKey}~${suffix}`)) {
        suffix += 1;
      }
      key = `${baseKey}~${suffix}`;
      this.#aliases.set(baseKey, key);
      item = undefined;
    }
    if (item === undefined) {
      if (text.length === 0) {
        return;
      }
      item = { kind: "text", channel, emitted: "", closed: false };
      this.#items.set(key, item);
      out.push({
        kind: "item.open",
        key: { providerItemId: key },
        item:
          channel === "agentMessage"
            ? { type: "agentMessage", text: "" }
            : { type: "reasoning", summary: [], content: [] },
      });
    }
    if (item.closed) {
      return;
    }
    if (text.length > item.emitted.length && text.startsWith(item.emitted)) {
      out.push({
        kind: "item.textDelta",
        key: { providerItemId: key },
        channel,
        text: text.slice(item.emitted.length),
      });
      item.emitted = text;
    }
    if (complete && item.emitted === text) {
      this.#closeText(key, item, text, out);
    }
  }

  #closeText(
    key: string,
    item: TextItem,
    text: string,
    out: ThreadDelta[],
  ): void {
    item.closed = true;
    out.push({
      kind: "item.textClose",
      key: { providerItemId: key },
      channel: item.channel,
      text,
    });
  }

  #toolCall(
    call: ToolCallView,
    out: ThreadDelta[],
    parentCallId?: string,
  ): ToolItem | undefined {
    const key = toolKey(call.callId);
    if (this.#items.has(key)) {
      return undefined;
    }
    const presenter = this.#args.presenterFor(call.name);
    const item: ToolItem = {
      kind: "tool",
      ...(parentCallId === undefined
        ? {}
        : { parentKey: toolKey(parentCallId) }),
      call,
      presenter,
      output: "",
      progress: new Set(),
      closed: false,
    };
    this.#items.set(key, item);
    out.push({
      kind: "item.open",
      key: keyOf(key, item),
      item: presenter.open(call),
      ...presented(presenter, call),
    });
    return item;
  }

  #nestedSlot(slot: LiveNestedSlot, out: ThreadDelta[]): void {
    const key = toolKey(slot.callId);
    if (!this.#items.has(key)) {
      const parent = this.#items.get(toolKey(slot.parentCallId));
      if (parent === undefined || parent.closed) {
        return;
      }
      this.#toolCall(
        {
          callId: slot.callId,
          name: slot.name,
          arguments: slot.arguments ?? {},
        },
        out,
        slot.parentCallId,
      );
    }
    const item = this.#items.get(key);
    if (item === undefined || item.kind !== "tool" || item.closed) {
      return;
    }
    if (slot.arguments !== undefined) {
      item.call = { ...item.call, arguments: slot.arguments };
    }
    if (slot.status !== "done") {
      this.#toolOutput(slot, out);
      return;
    }
    const known = this.#args.nested?.result(slot.callId)?.result;
    this.#closeTool(
      key,
      item,
      known === undefined
        ? {
            text: slot.summary?.error ?? item.output,
            isError: slot.summary?.isError === true,
            details: null,
            durationMs: slot.summary?.durationMs,
            codes: [],
          }
        : {
            ...known,
            durationMs: known.durationMs ?? slot.summary?.durationMs,
          },
      out,
    );
  }

  #closeNestedOf(
    parentCallId: string,
    details: unknown,
    out: ThreadDelta[],
  ): void {
    const nested = this.#args.nested;
    const summaries = callsOf(details);
    const callIds = new Set([
      ...summaries.map((call) => `${parentCallId}/c${call.id}`),
      ...(nested?.childrenOf(parentCallId) ?? []).map(
        (record) => record.callId,
      ),
      ...[...this.#items.entries()]
        .filter(
          ([, item]) =>
            item.kind === "tool" && item.parentKey === toolKey(parentCallId),
        )
        .map(([key]) => key.slice("tool:".length)),
    ]);
    const ordered = [...callIds].sort(
      (left, right) =>
        Number(left.slice(left.lastIndexOf("/c") + 2)) -
        Number(right.slice(right.lastIndexOf("/c") + 2)),
    );
    for (const callId of ordered) {
      const record = nested?.result(callId);
      const summary = summaries.find(
        (call) => `${parentCallId}/c${call.id}` === callId,
      );
      const key = toolKey(callId);
      if (!this.#items.has(key)) {
        const name = record?.name ?? summary?.name;
        if (name === undefined) {
          continue;
        }
        this.#toolCall(
          {
            callId,
            name,
            arguments:
              record?.arguments ?? previewArguments(summary?.args ?? ""),
          },
          out,
          parentCallId,
        );
      }
      const item = this.#items.get(key);
      if (item === undefined || item.kind !== "tool" || item.closed) {
        continue;
      }
      const cancelled =
        summary?.status === "cancelled" || summary?.status === "running";
      const background = summary?.status === BACKGROUND_CALL_STATUS;
      this.#closeTool(
        key,
        item,
        record?.result === undefined
          ? {
              text:
                summary?.error ??
                (cancelled
                  ? "The script ended before this call finished, so it was stopped."
                  : background
                    ? `${item.output}${item.output.length === 0 || item.output.endsWith("\n") ? "" : "\n"}${BACKGROUND_CALL_TEXT}`
                    : item.output),
              isError: summary?.status !== "ok" && !background,
              details: null,
              durationMs: summary?.durationMs,
              codes: cancelled || summary === undefined ? ["aborted"] : [],
            }
          : {
              ...record.result,
              durationMs: record.result.durationMs ?? summary?.durationMs,
            },
        out,
      );
    }
    nested?.forget(parentCallId);
  }

  #closeTool(
    key: string,
    item: ToolItem,
    result: ToolResultView,
    out: ThreadDelta[],
  ): void {
    item.closed = true;
    out.push({
      kind: "item.close",
      key: keyOf(key, item),
      ...presented(item.presenter, item.call),
      ...item.presenter.close(item.call, result),
    });
  }

  #toolOutput(slot: LiveToolSlot, out: ThreadDelta[]): void {
    const key = `tool:${slot.callId}`;
    const item = this.#items.get(key);
    if (item === undefined || item.kind !== "tool" || item.closed) {
      return;
    }
    const output = slot.output ?? "";
    if (output === item.output || output.length === 0) {
      return;
    }
    item.output = output;
    if (item.presenter.liveOutput === "command") {
      out.push({
        kind: "command.outputSnapshot",
        key: keyOf(key, item),
        text: output,
      });
      return;
    }
    if (item.presenter.liveOutput === "progress") {
      const trimmed = output.trimEnd();
      const message = trimmed.slice(trimmed.lastIndexOf("\n") + 1);
      if (item.progress.has(message)) {
        return;
      }
      item.progress.add(message);
      out.push({
        kind: "item.progress",
        key: keyOf(key, item),
        message,
      });
    }
  }

  #toolResult(
    callId: string,
    message: TranscriptMessage,
    diagnostics: readonly ToolDiagnosticView[],
    out: ThreadDelta[],
  ): void {
    const key = `tool:${callId}`;
    const item = this.#items.get(key);
    if (item === undefined || item.kind !== "tool" || item.closed) {
      return;
    }
    this.#closeNestedOf(callId, message.details, out);
    this.#closeTool(
      key,
      item,
      {
        text: withoutHarnessBlock(messageText(message), diagnostics),
        isError: message.isError === true,
        details: message.details ?? null,
        durationMs: message.durationMs,
        codes: diagnostics.flatMap((diagnostic) =>
          diagnostic.code === undefined ? [] : [diagnostic.code],
        ),
      },
      out,
    );
    this.#pictures(callId, message.details, out);
  }

  #pictures(callId: string, details: unknown, out: ThreadDelta[]): void {
    shownPicturesOf(details).forEach((picture, index) => {
      const key = { providerItemId: pictureKey(callId, index) };
      const item = { type: "imageView" as const, path: picture.path };
      out.push(
        { kind: "item.open", key, item },
        { kind: "item.close", key, item, status: "completed" },
      );
    });
  }
}
