import type { ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Hit, Search, ThreadSearch } from "../history/contract.ts";
import { matchedTerms, rank, searchTerms, snippet } from "../history/search.ts";
import { historyPlugin } from "../history/server.ts";
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts";

const q = (text: string) => encodeURIComponent(text);

describe("search terms", () => {
  it("splits on spaces, keeps quoted phrases, and ignores case and repeats", () => {
    expect(searchTerms('Lisbon "Pastel de Nata" lisbon  flights')).toEqual([
      "lisbon",
      "pastel de nata",
      "flights",
    ]);
    expect(searchTerms("   ")).toEqual([]);
  });
});

describe("matching a message", () => {
  const ferry = "The ferry to Cacilhas leaves from Cais do Sodré every twenty minutes.";

  it("wants every word, whatever the case, and keeps a phrase together", () => {
    expect(
      matchedTerms("We land on the 14th, flight TP1352.", searchTerms("FLIGHT tp1352")),
    ).toEqual(["flight", "tp1352"]);
    const proof = "Sourdough needs a longer proof in winter.";
    expect(matchedTerms(proof, searchTerms('"longer proof"'))).toEqual(["longer proof"]);
    expect(matchedTerms(proof, searchTerms('"proof longer"'))).toEqual([]);
  });

  it("falls back to the telling words a message has, and never to filler alone", () => {
    expect(matchedTerms(ferry, searchTerms("ferry bread"))).toEqual(["ferry"]);
    expect(
      matchedTerms(ferry, searchTerms("what time does the ferry leave for the river crossing")),
    ).toEqual(["ferry", "leave"]);
    expect(matchedTerms("What was the plan?", searchTerms("what was the weather"))).toEqual([]);
  });

  it("cuts a snippet around the first match, on one line", () => {
    expect(snippet(ferry, ["ferry"])).toBe(ferry);
    const long = `${"before ".repeat(40)}the\nlocker code is 4417${" after".repeat(80)}`;
    const cut = snippet(long, ["locker code"]);
    expect(cut.startsWith("…")).toBe(true);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).toContain("the locker code is 4417");
    expect(cut.length).toBeLessThanOrEqual(282);
  });
});

describe("ranking hits", () => {
  const hit = (messageId: string, matched: number, at: number): Hit => ({
    threadId: "t",
    threadTitle: "T",
    messageId,
    role: "user",
    at,
    snippet: "",
    matched,
  });

  it("keeps only the messages with every word when there are any, newest first", () => {
    const ranked = rank([hit("a", 2, 1), hit("b", 1, 2), hit("c", 2, 3)], 2, 10);
    expect(ranked.hits.map((found) => found.messageId)).toEqual(["c", "a"]);
    expect(ranked).toMatchObject({ partial: false, complete: true });
  });

  it("offers the closest ones when none has every word, and says so", () => {
    const ranked = rank([hit("a", 1, 1), hit("b", 3, 2), hit("c", 2, 3)], 4, 10);
    expect(ranked.hits.map((found) => found.messageId)).toEqual(["b", "c"]);
    expect(ranked.partial).toBe(true);
  });

  it("says there is more when it returns fewer than it found", () => {
    const ranked = rank([hit("a", 1, 1), hit("b", 1, 2)], 1, 1);
    expect(ranked.hits.map((found) => found.messageId)).toEqual(["b"]);
    expect(ranked.complete).toBe(false);
    expect(rank([], 1, 1)).toEqual({ hits: [], complete: true, partial: false });
  });
});

describe("searching what was said in other threads", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [historyPlugin]);
  });
  afterAll(() => bb.close());

  /** A thread that has been told something and has answered. */
  async function said(user: string, body: object): Promise<ThreadSummary> {
    const thread = await newThread(bb, user, body);
    await bb.follow(user, thread.id, settled);
    return bb.api<ThreadSummary>(user, "GET", `/api/v1/threads/${thread.id}`);
  }

  it("finds what was said in a person's other threads, and within one of them", async () => {
    const gym = await said("sawyer", { text: "My gym locker code is 4417." });
    const trip = await said("sawyer", { text: "We land in Lisbon on the 14th, flight TP1352." });

    const found = await bb.api<Search>(
      "sawyer",
      "GET",
      `/api/v1/history/search?query=${q("locker code")}`,
    );
    expect(found).toMatchObject({ partial: false, complete: true, skipped: 0 });
    expect(found.searched).toBeGreaterThanOrEqual(2);
    expect(found.hits.length).toBeGreaterThan(0);
    for (const hit of found.hits) {
      expect(hit).toMatchObject({ threadId: gym.id, threadTitle: gym.title });
      expect(hit.snippet).toContain("locker code is 4417");
    }
    expect(found.hits.map((hit) => hit.role)).toContain("user");

    // No message has both words, so the ones with either are offered, and marked as such.
    const mixed = await bb.api<Search>(
      "sawyer",
      "GET",
      `/api/v1/history/search?query=${q("locker lisbon")}&limit=50`,
    );
    expect(mixed.partial).toBe(true);
    expect([...new Set(mixed.hits.map((hit) => hit.threadId))].sort()).toEqual(
      [gym.id, trip.id].sort(),
    );
    // A limit arrives as text in a query, and is still a number to the operation.
    const one = await bb.api<Search>(
      "sawyer",
      "GET",
      `/api/v1/history/search?query=${q("locker lisbon")}&limit=1`,
    );
    expect(one.hits).toHaveLength(1);
    expect(one.complete).toBe(false);

    // Within one thread.
    const within = await bb.api<ThreadSearch>(
      "sawyer",
      "GET",
      `/api/v1/history/${trip.id}/search?query=${q("FLIGHT tp1352")}&limit=5`,
    );
    expect(within.partial).toBe(false);
    expect(within.hits[0]).toMatchObject({ threadId: trip.id, threadTitle: trip.title });
    expect(within.hits[0]!.snippet).toContain("flight TP1352");
    const none = await bb.api<ThreadSearch>(
      "sawyer",
      "GET",
      `/api/v1/history/${trip.id}/search?query=locker`,
    );
    expect(none.hits).toEqual([]);

    // Words are needed: filler alone finds nothing, and no words at all is refused.
    const filler = await bb.api<Search>(
      "sawyer",
      "GET",
      `/api/v1/history/search?query=${q("what was the")}`,
    );
    expect(filler.hits).toEqual([]);
    expect((await bb.request("sawyer", "GET", "/api/v1/history/search?query=%20")).status).toBe(
      400,
    );
    expect(
      (await bb.request("sawyer", "GET", `/api/v1/history/${trip.id}/search?query=%20`)).status,
    ).toBe(400);
  });

  it("lets the agent search the other threads, and not the one it is in", async () => {
    const first = await said("sawyer", { text: "The harbour gate password is marmalade." });
    const second = await said("sawyer", { text: "What was the harbour gate password?" });

    const { call } = await callTool(bb, second.id, "search_history", { query: "harbour gate" });
    expect(call.status).toBe("done");
    expect(call.output).toContain(`thread ${first.id} "${first.title}"`);
    expect(call.output).toContain("password is marmalade");
    // It searched the other threads, not the question it was just asked.
    expect(call.output).not.toContain(second.id);
    expect(call.output).not.toContain("What was the harbour gate password?");

    const nothing = await callTool(bb, second.id, "search_history", { query: "zeppelin" });
    expect(nothing.call.output).toContain("Nothing in the other threads matches that.");
  });

  it("does not find a teammate's private thread", async () => {
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Tidewater",
    });
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    );
    const key = sent.invitations[0]!.link.split("/").at(-1)!;
    await bb.person("maya");
    await bb.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`);

    const shared = await said("sawyer", {
      workspaceId: team.id,
      text: "The quarterly figures go to the kestrel folder.",
    });
    const hidden = await said("sawyer", {
      workspaceId: team.id,
      text: "My own kestrel notes, not for the team.",
      private: true,
    });
    const search = `/api/v1/history/search?workspaceId=${team.id}&query=kestrel`;
    const threadsOf = (found: Search) => [...new Set(found.hits.map((hit) => hit.threadId))].sort();

    // Whoever started the private thread finds it; a teammate finds only what is shared.
    expect(threadsOf(await bb.api<Search>("sawyer", "GET", search))).toEqual(
      [shared.id, hidden.id].sort(),
    );
    const hers = await bb.api<Search>("maya", "GET", search);
    expect(threadsOf(hers)).toEqual([shared.id]);
    expect(hers.searched).toBe(1);
    expect(
      (await bb.request("maya", "GET", `/api/v1/history/${hidden.id}/search?query=kestrel`)).status,
    ).toBe(404);

    // Her thread's agent searches as her, so it is kept from the private thread too.
    const mine = await said("maya", { workspaceId: team.id, text: "Where do the figures go?" });
    const { call } = await callTool(bb, mine.id, "search_history", { query: "kestrel" }, "maya");
    expect(call.output).toContain(`thread ${shared.id}`);
    expect(call.output).not.toContain(hidden.id);
    expect(call.output).not.toContain("not for the team");

    // Somebody outside the team is not let in at all.
    await bb.person("jon");
    expect((await bb.request("jon", "GET", search)).status).not.toBe(200);
  });
});
