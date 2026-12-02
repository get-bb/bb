/**
 * do-code: what the Channels side works out of a session on a thread, without drawing it
 * (docs/proposals/channels.md, sections 4 and 15): which of the agent's work goes above each of
 * its replies, what the line above the reply box says, whose sign-in pays, which models the
 * picker offers, a start that failed, and how the inbox names a session's place.
 */
import type { ModelCatalog } from "@do-code/client/appSettings";
import {
  mentionsAgent,
  type ChannelMessage,
  type ChannelSession,
  type Mentionable,
  type ModelOption,
  type SessionStatus,
  type ThinkingLevel,
  type ThreadChannel,
  type ThreadPause,
  type ThreadSummary,
} from "@do-code/protocol";

import { thinkingLabel } from "../../models";
import {
  timelineEntryIsPersistentResourceCard,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";

/**
 * The id a reply of the agent's is written into the place under, as the server makes it
 * (`agentMessageId` in packages/server/src/thread/channel.ts): the same for the same reply of
 * the same session, so that the page can tell which of the session's messages a reply is.
 */
export async function agentMessageId(threadId: string, messageId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${threadId}\n${messageId}`),
  );
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
  return `agent_${hex.join("").slice(0, 40)}`;
}

/** The message a row of a reply's words is part of: `<message key>:<part>` (threadTimeline.ts). */
export function replyKeyOf(itemId: string): string {
  const at = itemId.lastIndexOf(":");
  return at === -1 ? itemId : itemId.slice(0, at);
}

/**
 * What the session's own timeline draws as a card of its own rather than a step of its work: a
 * request for secrets (answered from its card), a page the agent drew, a plan it proposed, a
 * sub-thread it started, a fork or a handoff. The thread draws these as they are, never folded.
 */
export type SessionCard = Extract<
  TimelineEntry,
  { kind: "event" | "html-render" | "proposed-plan" }
>;

const isCard = (entry: TimelineEntry): entry is SessionCard =>
  entry.kind === "event" || entry.kind === "html-render" || entry.kind === "proposed-plan";

/**
 * Whether the session's timeline would still show a card: one of an attempt a steer superseded
 * folds away with that attempt, but a card that stays answerable, or a page, does not.
 */
const cardShown = (entry: SessionCard): boolean =>
  entry.attempt?.status !== "superseded" ||
  entry.kind === "html-render" ||
  timelineEntryIsPersistentResourceCard(entry);

/** A session's work, as the thread folds it: above each of the agent's replies, and after them. */
export type FoldedWork = {
  /** By the key of the reply's message in the session: the work done since the reply before. */
  readonly before: ReadonlyMap<string, readonly WorkLogEntry[]>;
  /** The work after the last reply: going on now, or what a run left without a word. */
  readonly after: readonly WorkLogEntry[];
  /** The cards of the same stretches (`SessionCard`), drawn under the folded line. */
  readonly cardsBefore: ReadonlyMap<string, readonly SessionCard[]>;
  readonly cardsAfter: readonly SessionCard[];
};

/**
 * Fold a session's rows (its timeline's entries, in order) to what goes above each of the
 * agent's replies: the steps taken since the reply before, across the people's messages, which
 * are in the thread already, and the cards among them. A reply made of several parts takes the
 * work between them too. `shown`: whether a reply (by its message's key) is in the thread yet;
 * one that is not (it is written into the place a moment after it is said) leaves its work with
 * what comes after.
 */
export function foldWork(
  entries: readonly TimelineEntry[],
  shown: (key: string) => boolean = () => true,
): FoldedWork {
  const before = new Map<string, WorkLogEntry[]>();
  const cardsBefore = new Map<string, SessionCard[]>();
  let bucket: WorkLogEntry[] = [];
  let cards: SessionCard[] = [];
  for (const entry of entries) {
    if (entry.kind === "work") {
      bucket.push(entry.entry);
      continue;
    }
    if (isCard(entry)) {
      if (cardShown(entry)) cards.push(entry);
      continue;
    }
    if (entry.kind !== "message" || entry.message.role !== "assistant") continue;
    if (entry.message.text.trim() === "") continue;
    const key = replyKeyOf(entry.message.id);
    if (!shown(key)) continue;
    const had = before.get(key);
    if (had === undefined) before.set(key, bucket);
    else had.push(...bucket);
    const hadCards = cardsBefore.get(key);
    if (hadCards === undefined) {
      if (cards.length > 0) cardsBefore.set(key, cards);
    } else hadCards.push(...cards);
    bucket = [];
    cards = [];
  }
  return { before, after: bucket, cardsBefore, cardsAfter: cards };
}

/** How a session stands, from its row as the page has it (the server's `sessionStatusOf`). */
export function sessionStatusOf(
  summary:
    | (Pick<ThreadSummary, "status" | "settledAt"> & Pick<ThreadSummary, "paused">)
    | undefined,
  told: ChannelSession | null,
): SessionStatus {
  if (summary === undefined) return told?.status ?? "idle";
  if (summary.status === "working") return "working";
  if (summary.status === "waiting") return "waiting";
  if (summary.settledAt !== null) return "settled";
  if (summary.paused !== undefined) return "paused";
  return summary.status === "error" ? "failed" : "idle";
}

/**
 * What the notice of a paused session says under its reason: when the limit resets, where the
 * provider said, who can carry it on, and that its work stays as it is (once it did any).
 */
export function pausedLine(input: {
  readonly pause: ThreadPause;
  /** "#storefront", or null in a direct message. */
  readonly place: string | null;
  readonly now: number;
  /** A time of day, as the page writes one: "3:00 PM". */
  readonly time: (at: number) => string;
}): string {
  const { pause } = input;
  const resets =
    pause.resetAt !== undefined && pause.resetAt > input.now
      ? `It resets ${pause.resetAt - input.now < 20 * 3_600_000 ? "at" : "on"} ${input.time(pause.resetAt)}. `
      : "";
  const who =
    input.place === null
      ? "Either of you can carry this on with your own sign-in."
      : `Anyone in ${input.place} can carry this on with their own sign-in.`;
  const stays = pause.kind === "no_sign_in" ? "" : " The branch and the sandbox stay as they are.";
  return `${resets}${who}${stays}`;
}

/**
 * The model "Continue on mine" carries a session on with, from the person's own list: the one
 * they chose, else the session's where they have it, else their own default.
 */
export function takeoverChoice(
  catalog: ModelCatalog | null,
  session: { readonly model: string; readonly thinking: ThinkingLevel },
  chosen: { readonly model: string; readonly thinking: ThinkingLevel | undefined } | null,
): { readonly model: string; readonly thinking: ThinkingLevel | undefined } | null {
  if (chosen !== null) return chosen;
  if (catalog === null) return null;
  if (catalog.models.some((one) => one.id === session.model)) return session;
  return { model: catalog.defaultModel, thinking: catalog.defaultThinking };
}

/** The model and effort in a few words, as the composer's picker names them: "Opus 5.5 high". */
export function modelWords(
  catalog: ModelCatalog | null,
  model: string,
  thinking: string | undefined,
): string {
  const known = catalog?.models.find((one) => one.id === model);
  const name = known?.name ?? model.split("/").at(-1) ?? model;
  // A model that does not reason has no effort to name, whatever its thread was set to.
  const reasons = known === undefined || (known.thinking?.length ?? 0) > 0;
  if (!reasons || thinking === undefined || thinking === "" || thinking === "off") return name;
  return `${name} ${thinkingLabel(thinking).toLowerCase()}`;
}

/** Whose sign-in a session runs on, in words: "Your sign-in", "Ada’s sign-in". */
export function payerWords(ownerId: string, me: string, nameOf: (userId: string) => string) {
  if (ownerId === me) return "Your sign-in";
  const first = nameOf(ownerId).split(/\s+/u)[0] || "Its owner";
  return `${first}’s sign-in`;
}

/**
 * The models the picker offers for a session: what the person runs, for their own; for someone
 * else's, what its owner can run, as the server says (`models.list` with the session's id), and
 * until it has said, nothing but the model it is on.
 */
export function modelsFor(
  catalog: ModelCatalog | null,
  ownedByMe: boolean,
  owners: readonly ModelOption[] | null,
  current: string,
): ModelCatalog | null {
  if (ownedByMe) return catalog;
  const models =
    owners ?? catalog?.models.filter((model) => model.id === current) ?? ([] as ModelOption[]);
  return { models, defaultModel: current };
}

/** How long a mention may wait for its session before the page says it did not start. */
export const START_GRACE_MS = 20_000;

/**
 * A message of the person's that asked for the agent and has no session on its thread: said
 * under it as a start that failed, with why where the server said (`startError`), else once it
 * has waited long enough. Null for every other message.
 */
export function startFailureOf(input: {
  readonly message: ChannelMessage;
  /** The session on the message's thread (its root's), if any. */
  readonly session: ChannelSession | null;
  readonly me: string;
  readonly now: number;
  readonly pending: boolean;
}): { readonly reason: string | null } | null {
  const { message } = input;
  if (input.session !== null || input.pending || message.deletedAt !== null) return null;
  if (message.author !== `person:${input.me}` || !mentionsAgent(message.text)) return null;
  if (message.startError !== undefined) return { reason: message.startError };
  return input.now - message.createdAt >= START_GRACE_MS ? { reason: null } : null;
}

/** The pseudo-person `@` offers first: the agent, mentioned as `@Agent`. */
export const AGENT_MENTIONABLE: Mentionable = { id: "agent", name: "Agent" };

/** What `@query` offers: the agent first where its name begins with what was typed, then people. */
export function withAgent<Person extends Mentionable>(
  query: string,
  people: readonly Person[],
): (Person | Mentionable)[] {
  const offered = "agent".startsWith(query.toLowerCase());
  return offered ? [AGENT_MENTIONABLE, ...people] : [...people];
}

/**
 * Where an inbox row's session lives, said under its title: `# name` for a channel, the other
 * person for a direct message (`other`, or "Direct message" until known). Null for a solo one.
 */
export function placeLabelOf(
  channel: ThreadChannel | undefined,
  other: string | undefined,
): string | null {
  if (channel === undefined) return null;
  if (channel.kind === "direct") return other ?? "Direct message";
  return `# ${channel.name}`;
}
