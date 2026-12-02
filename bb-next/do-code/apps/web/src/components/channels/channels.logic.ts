/**
 * do-code: what the Channels side works out from a team's places, without drawing anything:
 * the sidebar's rows and their weight, the rail's count, a place's messages with a line between
 * days, the line under a message that has replies, reactions, and the composer's `@` mentions.
 * See docs/proposals/channels.md, sections 3, 4 and 12.
 */
import {
  AGENT_HANDLE,
  authorOf,
  findMentions,
  handleOf,
  mentionWord,
  type AuthorId,
  type Channel,
  type ChannelCounts,
  type ChannelMessage,
  type ChannelReaction,
  type ChannelSession,
  type Mentionable,
} from "@do-code/protocol";

/* ---------- the sidebar ---------- */

export type PlaceRow = {
  readonly id: string;
  readonly kind: Channel["kind"];
  /** A channel's name, or the other person's in a direct message. */
  readonly label: string;
  readonly private: boolean;
  /** Whether the person is in it: only then does it have counts. */
  readonly member: boolean;
  /** Something waits: drawn heavier. */
  readonly unread: boolean;
  /** The number at its end: a direct message's waiting messages, a channel's mentions. */
  readonly count: number;
  /** The other person, in a direct message. */
  readonly with: string | null;
};

/** What waits for the person in one place: a direct message's messages, else their mentions. */
export function waitingIn(channel: Pick<Channel, "kind">, counts: ChannelCounts | undefined) {
  if (counts === undefined) return 0;
  return channel.kind === "direct" ? Math.max(counts.unread, counts.mentions) : counts.mentions;
}

/** The other person in a direct message: whoever is not the person, else themselves. */
export function otherIn(channel: Pick<Channel, "members">, me: string): string {
  return channel.members.find((member) => member !== me) ?? me;
}

/** The sidebar's two lists, each by name: the team's channels, then the direct messages. */
export function placeRows(
  channels: Iterable<Channel>,
  counts: ReadonlyMap<string, ChannelCounts>,
  me: string,
  nameOf: (userId: string) => string,
): { channels: PlaceRow[]; directs: PlaceRow[] } {
  const rows: PlaceRow[] = [];
  for (const channel of channels) {
    const mine = counts.get(channel.id);
    const other = channel.kind === "direct" ? otherIn(channel, me) : null;
    rows.push({
      id: channel.id,
      kind: channel.kind,
      label: other === null ? channel.name : nameOf(other),
      private: channel.private,
      member: channel.members.includes(me),
      unread: mine !== undefined && (mine.unread > 0 || mine.mentions > 0),
      count: waitingIn(channel, mine),
      with: other,
    });
  }
  const byLabel = (a: PlaceRow, b: PlaceRow) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  return {
    channels: rows.filter((row) => row.kind === "channel").sort(byLabel),
    directs: rows.filter((row) => row.kind === "direct").sort(byLabel),
  };
}

/** The rail's count on Channels: the direct messages and the mentions waiting, everywhere. */
export function railCountOf(
  channels: ReadonlyMap<string, Channel>,
  counts: ReadonlyMap<string, ChannelCounts>,
): number {
  let total = 0;
  for (const [id, mine] of counts) {
    const channel = channels.get(id);
    if (channel !== undefined) total += waitingIn(channel, mine);
  }
  return total;
}

/** A channel's name as the server takes it: lower case, words joined by `-`. */
export function channelNameOf(typed: string): string {
  return typed
    .trim()
    .toLowerCase()
    .replace(/^#+/u, "")
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/-{2,}/gu, "-")
    .slice(0, 80);
}

/* ---------- days and times ---------- */

const DAY_MS = 86_400_000;
const startOfDay = (at: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};
/** Whole days from `at`'s day to `now`'s (0 today, 1 yesterday). */
export const daysAgo = (at: number, now: number) =>
  Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);

/** The line between days: Today, Yesterday, a weekday this week, else the date. */
export function dayLabel(at: number, now: number, locale?: string): string {
  const ago = daysAgo(at, now);
  if (ago <= 0) return "Today";
  if (ago === 1) return "Yesterday";
  const date = new Date(at);
  if (ago < 7) return date.toLocaleDateString(locale, { weekday: "long" });
  return date.toLocaleDateString(locale, {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

/** When, in a few words, for "Last reply ...": a time today, else yesterday, a weekday or a date. */
export function whenLabel(at: number, now: number, time: (at: number) => string, locale?: string) {
  const ago = daysAgo(at, now);
  if (ago <= 0) return time(at);
  if (ago === 1) return "yesterday";
  const date = new Date(at);
  if (ago < 7) return date.toLocaleDateString(locale, { weekday: "long" });
  return date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

/* ---------- a place's messages ---------- */

/** Within this of the one before, by the same author, a message is drawn without its face. */
export const CONTINUED_WITHIN_MS = 5 * 60_000;

export type FeedRow =
  | { readonly kind: "day"; readonly key: string; readonly label: string }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly message: ChannelMessage;
      /** Drawn under the one before as more of it: no face, no name. */
      readonly continued: boolean;
    };

/** A place's messages, oldest first, with a line where a day begins. */
export function feedRows(
  messages: readonly ChannelMessage[],
  now: number,
  locale?: string,
): FeedRow[] {
  const rows: FeedRow[] = [];
  let day: number | undefined;
  let before: ChannelMessage | undefined;
  for (const message of messages) {
    const its = startOfDay(message.createdAt);
    if (its !== day) {
      day = its;
      before = undefined;
      rows.push({
        kind: "day",
        key: `day:${its}`,
        label: dayLabel(message.createdAt, now, locale),
      });
    }
    const continued =
      before !== undefined &&
      before.author === message.author &&
      before.deletedAt === null &&
      before.replyCount === 0 &&
      // A row (who took a session over) is no one's words, and words after it start afresh.
      before.kind === undefined &&
      message.kind === undefined &&
      message.createdAt - before.createdAt < CONTINUED_WITHIN_MS;
    rows.push({ kind: "message", key: message.id, message, continued });
    before = message;
  }
  return rows;
}

/* ---------- the reply line ---------- */

export type ReplyLine = {
  /** "1 reply", "3 replies"; empty before the first reply. */
  readonly count: string;
  /** The faces drawn: the latest repliers, at most three, the latest last. */
  readonly faces: readonly AuthorId[];
  /** How the thread stands: its session's status where it says one, else when the last reply was. */
  readonly state: string;
  /** What `state` is: the agent at work, waiting on someone, failed, or the time. */
  readonly tone: "working" | "waiting" | "failed" | "time";
};

/** What a session's status says in place of "Last reply ...": nothing for one at rest. */
export function sessionLabel(
  status: ChannelSession["status"],
): { state: string; tone: ReplyLine["tone"] } | null {
  if (status === "working") return { state: "Agent is working", tone: "working" };
  if (status === "waiting") return { state: "Needs an answer", tone: "waiting" };
  if (status === "failed") return { state: "Failed", tone: "failed" };
  if (status === "paused") return { state: "Paused, needs someone to pay", tone: "waiting" };
  return null;
}

/**
 * The line under a message of the place with replies, or with a session on its thread; null
 * for neither. `session` is the freshest word of the session (the store's `sessions`), else the
 * message's own.
 */
export function replyLineOf(
  message: Pick<ChannelMessage, "replyCount" | "lastReplyAt" | "repliers" | "session">,
  now: number,
  time: (at: number) => string,
  session: ChannelSession | null = message.session,
): ReplyLine | null {
  if (message.replyCount === 0 && session === null) return null;
  const count =
    message.replyCount === 0
      ? ""
      : message.replyCount === 1
        ? "1 reply"
        : `${message.replyCount} replies`;
  const faces = message.repliers.slice(-3);
  const said = session === null ? null : sessionLabel(session.status);
  if (said !== null) return { count, faces, ...said };
  const state =
    message.lastReplyAt === null ? "" : `Last reply ${whenLabel(message.lastReplyAt, now, time)}`;
  return { count, faces, state, tone: "time" };
}

/* ---------- reactions ---------- */

/** The common few a message can be given from its hover control. No emoji library. */
export const COMMON_EMOJI = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "✅", "🔥"] as const;

export type ReactionChip = {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
};

export function reactionChips(reactions: readonly ChannelReaction[], me: string): ReactionChip[] {
  const self: AuthorId = `person:${me}`;
  return reactions
    .filter((reaction) => reaction.by.length > 0)
    .map((reaction) => ({
      emoji: reaction.emoji,
      count: reaction.by.length,
      mine: reaction.by.includes(self),
    }));
}

/** Clicking a reaction: take yours off, or add yours. */
export const reactionToggle = (chip: ReactionChip) => (chip.mine ? "unreact" : "react");

/* ---------- authors ---------- */

/** Initials for a face: the first letters of the first and last words. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]!][0] ?? "";
  const last = words.length > 1 ? ([...words.at(-1)!][0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** One of a few quiet tints, the same for a person every time. */
export function tintOf(id: string, tints: number): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % tints;
}

export type Author = {
  readonly kind: "person" | "agent";
  readonly id: string;
  readonly name: string;
};

export function authorFrom(author: AuthorId, nameOf: (userId: string) => string): Author {
  const { kind, id } = authorOf(author);
  return { kind, id, name: kind === "agent" ? "Agent" : nameOf(id) };
}

/* ---------- mentions ---------- */

/** Pieces of a text, with each `@name` that names someone (or `@Agent`) apart. */
export type MentionPiece = { readonly text: string; readonly mention: boolean };

const MENTION_WORD = /(^|[^\p{L}\p{N}_.@-])(@[\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu;

export function mentionPieces(text: string, people: readonly Mentionable[]): MentionPiece[] {
  const pieces: MentionPiece[] = [];
  let from = 0;
  for (const match of text.matchAll(MENTION_WORD)) {
    const word = mentionWord(match[2]!);
    const at = match.index + match[1]!.length;
    const named =
      word.slice(1).toLowerCase() === AGENT_HANDLE || findMentions(word, people).length > 0;
    if (!named) continue;
    if (at > from) pieces.push({ text: text.slice(from, at), mention: false });
    pieces.push({ text: word, mention: true });
    from = at + word.length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from), mention: false });
  return pieces;
}

/** The `@` being typed just before the caret: where it starts and what follows it. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|[^\p{L}\p{N}_.@-])@([\p{L}\p{N}_.-]*)$/u.exec(before);
  if (match === null) return null;
  const query = match[2]!;
  if (query.length > 40) return null;
  return { start: before.length - query.length - 1, query };
}

/** The people `@query` offers, those whose handle or a name begins with it first. */
export function matchPeople<Person extends Mentionable>(
  query: string,
  people: readonly Person[],
  limit = 6,
): Person[] {
  const wanted = query.toLowerCase();
  const words = (person: Person) =>
    [handleOf(person), ...person.name.split(/\s+/u), person.email?.split("@")[0] ?? ""]
      .filter(Boolean)
      .map((word) => word.toLowerCase());
  const starts: Person[] = [];
  const contains: Person[] = [];
  for (const person of people) {
    const all = words(person);
    if (all.some((word) => word.startsWith(wanted))) starts.push(person);
    else if (all.some((word) => word.includes(wanted))) contains.push(person);
  }
  const byName = (a: Person, b: Person) => a.name.localeCompare(b.name);
  return [...starts.sort(byName), ...contains.sort(byName)].slice(0, limit);
}

/** The text with the `@` being typed made a mention of someone, and where the caret goes. */
export function insertMention(
  text: string,
  at: { start: number; query: string },
  person: Mentionable,
): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const said = `@${handleOf(person)} `;
  const rest = text.slice(end).replace(/^ /u, "");
  return { text: text.slice(0, at.start) + said + rest, caret: at.start + said.length };
}
