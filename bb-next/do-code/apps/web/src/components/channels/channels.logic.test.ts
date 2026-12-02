import type { Channel, ChannelCounts, ChannelMessage, ChannelSession } from "@do-code/protocol";
import { describe, expect, it } from "vite-plus/test";

import {
  channelNameOf,
  dayLabel,
  feedRows,
  initialsOf,
  insertMention,
  matchPeople,
  mentionAt,
  mentionPieces,
  placeRows,
  railCountOf,
  reactionChips,
  reactionToggle,
  replyLineOf,
  whenLabel,
} from "./channels.logic";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime();
const NOW = at(14, 12);
const at10 = at(14, 10);
const time = (when: number) => {
  const date = new Date(when);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const message = (over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "m1",
  channelId: "c1",
  parentId: null,
  author: "person:ada",
  text: "hello",
  mentions: [],
  n: 1,
  seq: 1,
  createdAt: at(14, 10),
  editedAt: null,
  deletedAt: null,
  reactions: [],
  replyCount: 0,
  lastReplyAt: null,
  repliers: [],
  session: null,
  ...over,
});

const channel = (over: Partial<Channel> = {}): Channel => ({
  id: "c1",
  workspaceId: "w",
  kind: "channel",
  name: "general",
  description: "",
  private: false,
  createdBy: "ada",
  createdAt: 0,
  members: ["me", "ada"],
  seq: 1,
  ...over,
});
const counts = (unread: number, mentions: number): ChannelCounts => ({ read: 0, unread, mentions });

const PEOPLE = [
  { id: "ada", name: "Ada Lovelace", email: "ada@example.com" },
  { id: "grace", name: "Grace Hopper", email: "gh@example.com" },
  { id: "lin", name: "Lin Tran", email: "lin@example.com" },
];

describe("the sidebar", () => {
  const names: Record<string, string> = { ada: "Ada Lovelace", lin: "Lin Tran", me: "Me" };
  const nameOf = (id: string) => names[id] ?? id;

  it("lists channels and direct messages apart, each by name", () => {
    const rows = placeRows(
      [
        channel({ id: "c2", name: "releases" }),
        channel({ id: "c1", name: "api" }),
        channel({ id: "d1", kind: "direct", name: "", members: ["me", "lin"], private: true }),
        channel({ id: "d2", kind: "direct", name: "", members: ["ada", "me"], private: true }),
      ],
      new Map(),
      "me",
      nameOf,
    );
    expect(rows.channels.map((row) => row.label)).toEqual(["api", "releases"]);
    expect(rows.directs.map((row) => [row.label, row.with])).toEqual([
      ["Ada Lovelace", "ada"],
      ["Lin Tran", "lin"],
    ]);
  });

  it("weighs a place with anything unread, and numbers only direct messages and mentions", () => {
    const rows = placeRows(
      [
        channel({ id: "quiet" }),
        channel({ id: "busy", name: "busy" }),
        channel({ id: "named", name: "named" }),
        channel({ id: "d1", kind: "direct", name: "", members: ["me", "ada"] }),
        channel({ id: "elsewhere", name: "elsewhere", members: ["ada"] }),
      ],
      new Map([
        ["quiet", counts(0, 0)],
        ["busy", counts(4, 0)],
        ["named", counts(2, 1)],
        ["d1", counts(3, 0)],
      ]),
      "me",
      nameOf,
    );
    const of = (id: string) => [...rows.channels, ...rows.directs].find((row) => row.id === id)!;
    expect([of("quiet").unread, of("quiet").count]).toEqual([false, 0]);
    expect([of("busy").unread, of("busy").count]).toEqual([true, 0]);
    expect([of("named").unread, of("named").count]).toEqual([true, 1]);
    expect([of("d1").unread, of("d1").count]).toEqual([true, 3]);
    // A public channel they are not in has no counts: never heavier, never a number.
    expect([of("elsewhere").member, of("elsewhere").unread, of("elsewhere").count]).toEqual([
      false,
      false,
      0,
    ]);
  });

  it("counts on the rail what waits in direct messages and the mentions", () => {
    const channels = new Map([
      ["c1", channel()],
      ["d1", channel({ id: "d1", kind: "direct" })],
    ]);
    expect(
      railCountOf(
        channels,
        new Map([
          ["c1", counts(9, 2)],
          ["d1", counts(3, 1)],
        ]),
      ),
    ).toBe(5);
    expect(railCountOf(channels, new Map())).toBe(0);
  });

  it("makes a channel's name as the server takes it", () => {
    expect(channelNameOf("  #Release Notes 2.4! ")).toBe("release-notes-24");
    expect(channelNameOf("a  --  b")).toBe("a-b");
  });
});

describe("days", () => {
  it("are Today, Yesterday, a weekday this week, else the date", () => {
    expect(dayLabel(at(14, 1), NOW, "en-US")).toBe("Today");
    expect(dayLabel(at(13, 23), NOW, "en-US")).toBe("Yesterday");
    expect(dayLabel(at(10, 9), NOW, "en-US")).toBe("Tuesday");
    expect(dayLabel(at(2, 9), NOW, "en-US")).toBe("November 2");
    expect(dayLabel(new Date(2025, 0, 3).getTime(), NOW, "en-US")).toBe("January 3, 2025");
  });

  it("put a line where each day begins, oldest first", () => {
    const rows = feedRows(
      [
        message({ id: "a", createdAt: at(13, 16) }),
        message({ id: "b", createdAt: at(14, 9), author: "person:lin" }),
        message({ id: "c", createdAt: at(14, 10), author: "person:ada" }),
      ],
      NOW,
      "en-US",
    );
    expect(rows.map((row) => (row.kind === "day" ? row.label : row.key))).toEqual([
      "Yesterday",
      "a",
      "Today",
      "b",
      "c",
    ]);
  });

  it("draw a message just after its author's last as more of it", () => {
    const rows = feedRows(
      [
        message({ id: "a", createdAt: at(14, 10, 0) }),
        message({ id: "b", createdAt: at(14, 10, 2) }),
        message({ id: "c", createdAt: at(14, 10, 20) }),
        message({ id: "d", createdAt: at(14, 10, 21), author: "person:lin" }),
        message({ id: "e", createdAt: at(14, 10, 22), author: "person:lin", replyCount: 2 }),
        message({ id: "f", createdAt: at(14, 10, 23), author: "person:lin" }),
      ],
      NOW,
    );
    const continued = rows.flatMap((row) =>
      row.kind === "message" ? [[row.key, row.continued]] : [],
    );
    expect(continued).toEqual([
      ["a", false],
      ["b", true],
      ["c", false],
      ["d", false],
      ["e", true],
      // After a message with replies, its reply line stands between: a face again.
      ["f", false],
    ]);
  });
});

describe("the reply line", () => {
  it("is none for a message without replies", () => {
    expect(replyLineOf(message(), NOW, time)).toBeNull();
  });

  it("says how many, the latest three faces, and when the last was", () => {
    const line = replyLineOf(
      message({
        replyCount: 4,
        lastReplyAt: at(14, 10, 9),
        repliers: ["person:a", "person:b", "person:c", "person:d"],
      }),
      NOW,
      time,
    );
    expect(line).toEqual({
      count: "4 replies",
      faces: ["person:b", "person:c", "person:d"],
      state: "Last reply 10:09",
      tone: "time",
    });
    expect(
      replyLineOf(
        message({ replyCount: 1, lastReplyAt: at(13, 9), repliers: ["person:a"] }),
        NOW,
        time,
      )?.state,
    ).toBe("Last reply yesterday");
    expect(replyLineOf(message({ replyCount: 1, lastReplyAt: at(13, 9) }), NOW, time)?.count).toBe(
      "1 reply",
    );
  });

  it("says a session's status in place of the last reply", () => {
    const at = (status: ChannelSession["status"]) =>
      replyLineOf(
        message({
          replyCount: 6,
          lastReplyAt: at10,
          repliers: ["person:ada", "agent:thr_1"],
          session: { id: "thr_1", status, quiet: false },
        }),
        NOW,
        time,
      );
    expect(at("working")).toMatchObject({
      count: "6 replies",
      state: "Agent is working",
      tone: "working",
      faces: ["person:ada", "agent:thr_1"],
    });
    expect(at("waiting")).toMatchObject({ state: "Needs an answer", tone: "waiting" });
    expect(at("failed")).toMatchObject({ state: "Failed", tone: "failed" });
    expect(at("idle")).toMatchObject({ state: "Last reply 10:00", tone: "time" });
    expect(at("settled")).toMatchObject({ state: "Last reply 10:00", tone: "time" });
  });

  it("is drawn for a session before anyone replied, with no count, and reads the freshest word", () => {
    const started = message({ session: { id: "thr_1", status: "working", quiet: false } });
    expect(replyLineOf(started, NOW, time)).toMatchObject({ count: "", state: "Agent is working" });
    expect(
      replyLineOf(started, NOW, time, { id: "thr_1", status: "failed", quiet: false })?.state,
    ).toBe("Failed");
  });

  it("says when as a weekday this week, else a date", () => {
    expect(whenLabel(at(10, 9), NOW, time, "en-US")).toBe("Tuesday");
    expect(whenLabel(at(1, 9), NOW, time, "en-US")).toBe("Nov 1");
  });
});

describe("reactions", () => {
  it("count each emoji and tell the person's own apart", () => {
    const chips = reactionChips(
      [
        { emoji: "👍", by: ["person:ada", "person:me"] },
        { emoji: "🎉", by: ["person:ada"] },
      ],
      "me",
    );
    expect(chips).toEqual([
      { emoji: "👍", count: 2, mine: true },
      { emoji: "🎉", count: 1, mine: false },
    ]);
    expect(chips.map(reactionToggle)).toEqual(["unreact", "react"]);
  });
});

describe("mentions", () => {
  it("are found just before the caret, after a space or at the start", () => {
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("hi @gr", 6)).toEqual({ start: 3, query: "gr" });
    expect(mentionAt("hi @gr there", 6)).toEqual({ start: 3, query: "gr" });
    expect(mentionAt("mail me@ex", 10)).toBeNull();
    expect(mentionAt("hi @grace there", 15)).toBeNull();
  });

  it("offer the people whose name begins with what was typed, then those that contain it", () => {
    expect(matchPeople("", PEOPLE).map((one) => one.id)).toEqual(["ada", "grace", "lin"]);
    expect(matchPeople("gr", PEOPLE).map((one) => one.id)).toEqual(["grace"]);
    expect(matchPeople("HOP", PEOPLE).map((one) => one.id)).toEqual(["grace"]);
    const more = [...PEOPLE, { id: "rae", name: "Rachel Zed" }];
    expect(matchPeople("ra", more).map((one) => one.id)).toEqual(["rae", "grace", "lin"]);
    expect(matchPeople("zz", PEOPLE)).toEqual([]);
  });

  it("put the person's handle in for what was typed, with a space after", () => {
    expect(insertMention("hi @gr", { start: 3, query: "gr" }, PEOPLE[1]!)).toEqual({
      text: "hi @GraceHopper ",
      caret: 16,
    });
    expect(insertMention("@ there", { start: 0, query: "" }, PEOPLE[0]!)).toEqual({
      text: "@AdaLovelace there",
      caret: 13,
    });
  });

  it("are drawn apart where they name someone or the agent", () => {
    expect(mentionPieces("@ada and @Agent, not @nobody or a@b.c", PEOPLE)).toEqual([
      { text: "@ada", mention: true },
      { text: " and ", mention: false },
      { text: "@Agent", mention: true },
      { text: ", not @nobody or a@b.c", mention: false },
    ]);
    expect(mentionPieces("ping @GraceHopper.", PEOPLE)).toEqual([
      { text: "ping ", mention: false },
      { text: "@GraceHopper", mention: true },
      { text: ".", mention: false },
    ]);
  });

  it("are read in time linear in a long run of dots, which every reader's tab draws", () => {
    const text = `@a${".".repeat(39_990)}b`;
    const started = performance.now();
    expect(mentionPieces(text, PEOPLE)).toEqual([{ text, mention: false }]);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("faces", () => {
  it("take the first letters of the first and last names", () => {
    expect(initialsOf("Ada Lovelace")).toBe("AL");
    expect(initialsOf("grace")).toBe("G");
    expect(initialsOf("Jean Luc Picard")).toBe("JP");
    expect(initialsOf("  ")).toBe("?");
  });
});
