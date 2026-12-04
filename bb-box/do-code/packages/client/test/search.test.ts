// The search of what was said in a person's threads (`createThreadSearch`): what is asked of the
// history plugin, and which of its hits are matches the page can show.
import { describe, expect, it } from "vitest";
import {
  createThreadSearch,
  searchMatches,
  type HistoryHit,
} from "../src/search.ts";

const T0 = 1_700_000_000_000;
const hit = (
  threadId: string,
  at: number | null = T0,
  snippet = `said it in ${threadId}`,
): HistoryHit => ({
  threadId,
  role: "assistant",
  at,
  snippet,
});

describe("what a search found", () => {
  it("is a match in a thread the person has a row for, and nowhere else", () => {
    const matches = searchMatches(
      [hit("a"), hit("someone_else", null)],
      [{ id: "a", parentId: null }],
    );
    expect(matches).toEqual([
      { threadId: "a", source: "assistant", snippet: "said it in a", at: T0 },
    ]);
  });

  it("is cut to 240 characters, and says no time where the message had none", () => {
    const matches = searchMatches(
      [{ threadId: "a", role: "user", at: null, snippet: "x".repeat(400) }],
      [{ id: "a", parentId: null }],
    );
    expect(matches).toMatchObject([
      { threadId: "a", source: "user", at: null },
    ]);
    expect(matches[0]!.snippet).toHaveLength(240);
    expect(matches[0]!.snippet.endsWith("…")).toBe(true);
  });

  it("found in a sub-thread, is a match in the thread at the top of it", () => {
    const rows = [
      { id: "top", parentId: null },
      { id: "child", parentId: "top" },
      { id: "grandchild", parentId: "child" },
    ];
    expect(
      searchMatches([hit("grandchild")], rows).map((match) => match.threadId),
    ).toEqual(["top"]);
  });
});

describe("searching", () => {
  const rowsOf = (ids: string[]) => {
    let listed = false;
    return {
      get listedYet() {
        return listed;
      },
      listed: async () => {
        listed = true;
      },
      state: () => ({
        rows: new Map(ids.map((id) => [id, { id, parentId: null }])) as never,
        status: "live" as const,
      }),
    };
  };

  it("asks the history plugin once the rows were read, with the query trimmed", async () => {
    const calls: { op: string; input: Record<string, unknown> }[] = [];
    const rows = rowsOf(["thr_new"]);
    const search = createThreadSearch({
      call: async (op, input) => {
        expect(rows.listedYet).toBe(true);
        calls.push({ op, input });
        return {
          hits: [hit("thr_new"), hit("thr_of_someone_else")],
          complete: true,
          partial: false,
          searched: 1,
          skipped: 0,
        };
      },
      rows,
    });
    expect(await search.search("  walrus ", 5)).toEqual([
      {
        threadId: "thr_new",
        source: "assistant",
        snippet: "said it in thr_new",
        at: T0,
      },
    ]);
    expect(calls).toEqual([
      { op: "history.search", input: { query: "walrus", limit: 5 } },
    ]);
    await search.search("walrus");
    expect(calls.at(-1)!.input).toEqual({ query: "walrus" });
  });

  it("asks nothing for a query shorter than two characters or longer than 200", async () => {
    const calls: string[] = [];
    const search = createThreadSearch({
      call: async (op) => {
        calls.push(op);
        return { hits: [] };
      },
      rows: rowsOf([]),
    });
    expect(await search.search(" a ")).toEqual([]);
    expect(await search.search("x".repeat(201))).toEqual([]);
    expect(calls).toEqual([]);
  });
});
