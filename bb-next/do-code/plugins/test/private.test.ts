import { personalWorkspaceId, type ThreadState, type ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Search } from "../history/contract.ts";
import type { Memory } from "../memory/contract.ts";
import { MOVED, NOT_SHARED } from "../memory/server.ts";
import type { ScheduleSummary } from "../schedules/contract.ts";
import type { Summary } from "../usage/contract.ts";
import { type Bb, callTool, deployment, settled } from "./helpers.ts";

/**
 * A private thread is its owner's and its collaborators'. A team of three has one: Sawyer owns
 * it, Maya is invited to it, and Jon, an admin of the team, is not. Every plugin that shows
 * something across the threads of a workspace is asked what Jon, and an agent whose thread Jon
 * reads, learns of it.
 */
describe("a private thread, across the plugins", () => {
  let bb: Bb;
  let teamId: string;
  /** Sawyer's private thread, with Maya invited. */
  let secret: ThreadSummary;
  /** A thread of Sawyer's that everyone in the team reads. */
  let open: ThreadSummary;
  /** A private thread of Sawyer's alone. */
  let alone: ThreadSummary;
  /** A thread of Jon's that everyone in the team reads. */
  let jons: ThreadSummary;

  const said = async (user: string, body: Record<string, unknown>) => {
    const thread = await bb.api<ThreadSummary>(user, "POST", "/api/v1/threads", {
      workspaceId: teamId,
      ...body,
    });
    await bb.follow(user, thread.id, settled);
    return thread;
  };
  const status = async (user: string, method: string, path: string, body?: unknown) =>
    (await bb.request(user, method, path, body)).status;

  beforeAll(async () => {
    bb = await deployment();
    for (const id of ["maya", "jon"]) await bb.person(id);
    teamId = (
      await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    ).id;
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${teamId}/invitations`,
      { who: ["maya@example.com", "jon@example.com"] },
    );
    for (const [index, who] of ["maya", "jon"].entries()) {
      const key = sent.invitations[index]!.link.split("/").at(-1)!;
      await bb.api(who, "POST", `/api/v1/workspaces/invitation/${key}/accept`);
    }
    await bb.api("sawyer", "PATCH", `/api/v1/workspaces/${teamId}/members/jon`, { role: "admin" });

    secret = await said("sawyer", {
      text: "The osprey acquisition closes in March.",
      private: true,
    });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${secret.id}`, { title: "Project Kestrel" });
    await bb.api("sawyer", "POST", `/api/v1/threads/${secret.id}/collaborators`, {
      userId: "maya",
    });
    open = await said("sawyer", { text: "The osprey nest on the pier is back." });
    alone = await said("sawyer", { text: "Notes to myself.", private: true });
    jons = await said("jon", { text: "What is everyone working on?" });
  });
  afterAll(() => bb.close());

  it("is not found by a search, by a person or by an agent whose thread others read", async () => {
    const search = `/api/v1/history/search?workspaceId=${teamId}&query=osprey`;
    const threadsOf = (found: Search) => [...new Set(found.hits.map((hit) => hit.threadId))].sort();
    for (const who of ["sawyer", "maya"]) {
      expect(threadsOf(await bb.api<Search>(who, "GET", search))).toEqual(
        [secret.id, open.id].sort(),
      );
    }
    const his = await bb.api<Search>("jon", "GET", search);
    expect(threadsOf(his)).toEqual([open.id]);
    expect(JSON.stringify(his)).not.toContain("acquisition");
    expect(JSON.stringify(his)).not.toContain("Kestrel");
    expect(await status("jon", "GET", `/api/v1/history/${secret.id}/search?query=osprey`)).toBe(
      404,
    );
    expect(await status("maya", "GET", `/api/v1/history/${secret.id}/search?query=osprey`)).toBe(
      200,
    );

    // Jon's agent searches as Jon.
    const asked = await callTool(bb, jons.id, "search_history", { query: "osprey" }, "jon");
    expect(asked.call.output).toContain(`thread ${open.id}`);
    expect(asked.call.output).not.toContain(secret.id);
    expect(asked.call.output).not.toContain("acquisition");

    // Sawyer may read it, but what his agent finds in a thread Jon reads is Jon's to read too.
    const carried = await callTool(bb, open.id, "search_history", { query: "acquisition March" });
    expect(carried.call.output).not.toContain(secret.id);
    expect(carried.call.output).not.toContain("closes in March");
    expect(carried.call.output).not.toContain("Kestrel");
    // In a thread only he reads, it is found.
    const kept = await callTool(bb, alone.id, "search_history", { query: "acquisition March" });
    expect(kept.call.output).toContain(`thread ${secret.id}`);
    // And nothing of his own thread is carried into the one Maya reads as well.
    const back = await callTool(bb, secret.id, "search_history", { query: "notes myself" });
    expect(back.call.output).not.toContain(alone.id);
  });

  it("is counted in what a workspace spent, and named only to who may read it", async () => {
    const summaryOf = (user: string) =>
      bb.api<Summary>(user, "GET", `/api/v1/usage?workspaceId=${teamId}`);
    // A thread reports what it spent a moment after it comes to rest.
    await vi.waitFor(
      async () => {
        const named = (await summaryOf("sawyer")).threads.map((row) => row.threadId);
        expect(named).toEqual(expect.arrayContaining([secret.id, open.id, alone.id, jons.id]));
      },
      { timeout: 20_000, interval: 100 },
    );
    const [mine, hers, his] = await Promise.all(["sawyer", "maya", "jon"].map(summaryOf));
    expect(mine!.threads.find((row) => row.threadId === secret.id)?.title).toBe("Project Kestrel");
    expect(hers!.threads.map((row) => row.threadId)).toContain(secret.id);
    expect(hers!.threads.map((row) => row.threadId)).not.toContain(alone.id);

    expect(JSON.stringify(his)).not.toContain(secret.id);
    expect(JSON.stringify(his)).not.toContain(alone.id);
    expect(JSON.stringify(his)).not.toContain("Kestrel");
    expect(his!.threads.map((row) => row.threadId)).toEqual(
      expect.arrayContaining([open.id, jons.id]),
    );
    expect(his!.threads.every((row) => typeof row.title === "string")).toBe(true);
    // What he is not shown by name is still in the totals, and with the rest.
    expect(his!.total).toEqual(mine!.total);
    expect(his!.members).toEqual(mine!.members);
    const tokens = (rows: { input: number; output: number }[]) =>
      rows.reduce((sum, row) => sum + row.input + row.output, 0);
    expect(tokens([...his!.threads, his!.otherThreads])).toBe(tokens([his!.total]));
    expect(tokens([his!.otherThreads])).toBeGreaterThan(tokens([mine!.otherThreads]));
  });

  it("is not named, with its folders, to an agent whose thread others read", async () => {
    const track = (user: string, threadId: string, path: string) =>
      bb.api(user, "POST", `/api/v1/resources/${threadId}`, {
        kind: "folder",
        title: path,
        data: { machine: "shell", path },
      });
    await track("sawyer", secret.id, "/srv/kestrel-ledgers");
    await track("sawyer", open.id, "/srv/pier-camera");
    expect(await status("jon", "GET", `/api/v1/resources/${secret.id}`)).toBe(404);
    expect(
      await status("jon", "POST", `/api/v1/resources/${secret.id}`, { kind: "folder", title: "x" }),
    ).toBe(404);

    const his = await callTool(bb, jons.id, "machines", { action: "list" }, "jon");
    expect(his.call.output).toContain("/srv/pier-camera");
    expect(his.call.output).not.toContain("kestrel-ledgers");
    expect(his.call.output).not.toContain("Kestrel");
    expect(JSON.stringify(his.call)).not.toContain(secret.id);

    // Sawyer's own agent, in a thread Jon reads, is not shown it either; in his own, it is.
    const carried = await callTool(bb, open.id, "machines", { action: "list" });
    expect(JSON.stringify(carried.call)).not.toContain("kestrel-ledgers");
    expect(JSON.stringify(carried.call)).not.toContain("Kestrel");
    const kept = await callTool(bb, alone.id, "machines", { action: "list" });
    expect(kept.call.output).toContain("/srv/kestrel-ledgers");
    expect(kept.call.output).toContain("/srv/pier-camera");
    // The thread Maya reads too is not shown what is in the one that is his alone.
    await track("sawyer", alone.id, "/srv/only-mine");
    const shared = await callTool(bb, secret.id, "machines", { action: "list" });
    expect(shared.call.output).not.toContain("only-mine");
  });

  it("keeps the schedules made in it, and what they report, to who may read it", async () => {
    const listOf = async (user: string) =>
      (
        await bb.api<{ schedules: ScheduleSummary[] }>(
          user,
          "GET",
          `/api/v1/schedules?workspaceId=${teamId}`,
        )
      ).schedules;
    const hidden = await callTool(bb, secret.id, "schedule", {
      action: "create",
      schedule: "every 2h",
      prompt: "Check the kestrel data room for new filings",
    });
    expect(hidden.call.output ?? "").toContain("Scheduled.");
    const shown = await callTool(bb, open.id, "schedule", {
      action: "create",
      schedule: "every 3h",
      prompt: "Look at the pier camera",
    });
    expect(shown.call.output ?? "").toContain("Scheduled.");

    const mine = await listOf("sawyer");
    const made = mine.find((schedule) => schedule.threadId === secret.id)!;
    expect(mine.map((schedule) => schedule.threadId).sort()).toEqual([secret.id, open.id].sort());
    expect((await listOf("maya")).map((schedule) => schedule.id)).toContain(made.id);

    const his = await listOf("jon");
    expect(his.map((schedule) => schedule.threadId)).toEqual([open.id]);
    expect(JSON.stringify(his)).not.toContain("data room");
    expect(JSON.stringify(his)).not.toContain(secret.id);
    // Nor is it his to change, run or take away by an id he was never given.
    expect(
      await status("jon", "PATCH", `/api/v1/schedules/${made.id}?workspaceId=${teamId}`, {
        enabled: false,
      }),
    ).toBe(404);
    expect(
      await status("jon", "POST", `/api/v1/schedules/${made.id}/run?workspaceId=${teamId}`),
    ).toBe(404);
    expect(
      await status("jon", "DELETE", `/api/v1/schedules/${made.id}?workspaceId=${teamId}`),
    ).toBe(404);
    expect((await listOf("sawyer")).find((schedule) => schedule.id === made.id)).toMatchObject({
      enabled: true,
      runCount: 0,
    });

    // An agent lists into its thread: Jon's, and Sawyer's in a thread Jon reads, are not shown it.
    for (const [threadId, user] of [
      [jons.id, "jon"],
      [open.id, "sawyer"],
    ] as const) {
      const listed = await callTool(bb, threadId, "schedule", { action: "list" }, user);
      expect(listed.call.output).toContain("pier camera");
      expect(JSON.stringify(listed.call)).not.toContain("data room");
    }
    const own = await callTool(bb, secret.id, "schedule", { action: "list" });
    expect(own.call.output).toContain("data room");
  });

  it("has what it started, and what that started, found by its people's searches and by nobody else's", async () => {
    // Two threads with something to find, put under the private one as a sub-agent's are: one
    // it started, and one that one started. Neither row says it is private.
    const under = async (text: string, parentId: string) => {
      const thread = await said("sawyer", { text });
      await bb.platform.db.run(
        "UPDATE docode_threads SET parent_id = ?, kind = 'sub', created_by = NULL WHERE id = ?",
        parentId,
        thread.id,
      );
      await bb.platform.db.run("DELETE FROM docode_thread_users WHERE thread_id = ?", thread.id);
      return thread;
    };
    const child = await under("The heron ledger is audited in June.", secret.id);
    const grandchild = await under("The heron ledger has a gap in April.", child.id);
    const search = `/api/v1/history/search?workspaceId=${teamId}&query=heron`;
    const found = async (who: string) =>
      [
        ...new Set((await bb.api<Search>(who, "GET", search)).hits.map((hit) => hit.threadId)),
      ].sort();
    for (const who of ["sawyer", "maya"]) {
      expect(await found(who), who).toEqual([child.id, grandchild.id].sort());
    }
    expect(await found("jon")).toEqual([]);
    for (const id of [child.id, grandchild.id]) {
      expect(await status("jon", "GET", `/api/v1/history/${id}/search?query=heron`)).toBe(404);
      expect(await status("maya", "GET", `/api/v1/history/${id}/search?query=heron`)).toBe(200);
    }
    // Taken out of the first thread, Maya finds none of it; invited again, all of it.
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${secret.id}/collaborators/maya`);
    expect(await found("maya")).toEqual([]);
    await bb.api("sawyer", "POST", `/api/v1/threads/${secret.id}/collaborators`, {
      userId: "maya",
    });
    expect(await found("maya")).toEqual([child.id, grandchild.id].sort());
    // Jon's agent searches as Jon. (Last: what it asks is then in a thread everyone reads.)
    const asked = await callTool(bb, jons.id, "search_history", { query: "heron ledger" }, "jon");
    expect(asked.call.output).not.toContain("heron ledger is");
    expect(asked.call.output).not.toContain("gap in April");
  });

  it("reads the workspace's memory and writes only its owner's, and says where a note went", async () => {
    const memoryOf = (user: string, workspaceId: string) =>
      bb.api<Memory>(user, "GET", `/api/v1/memory?workspaceId=${encodeURIComponent(workspaceId)}`);
    const own = personalWorkspaceId("sawyer");
    /** The memory section as a thread's agent is shown it. Slow: about twenty seconds each. */
    const shown = async (user: string, threadId: string) => {
      const before = (await bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`))
        .messages.length;
      await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
        text: "/prompt memory",
        requestId: crypto.randomUUID(),
      });
      const state = await bb.follow(
        user,
        threadId,
        (next) => settled(next) && next.messages.length >= before + 2,
      );
      return JSON.stringify(state.messages.at(-1));
    };

    // A thread everyone reads writes to the workspace's memory, as before.
    const team = await callTool(bb, open.id, "memory", {
      action: "add",
      scope: "workspace",
      content: "Deploys go out on Tuesdays.",
    });
    expect(team.call.status, team.call.output).toBe("done");
    expect(team.call.output).toContain("Saved to the workspace's memory");
    expect(team.call.output).not.toContain("private");
    expect((await memoryOf("jon", teamId)).notes).toBe("Deploys go out on Tuesdays.");

    // A private one reads it, and is told what happens to what it saves.
    const quiet = await said("sawyer", { text: "Kestrel, between us.", private: true });
    const told = await shown("sawyer", quiet.id);
    expect(told).toContain("Deploys go out on Tuesdays.");
    expect(told).toContain("This thread is private. You still read the workspace's memory");

    // What it saves for the workspace goes to its owner's memory instead, and the tool says so.
    const note = await callTool(bb, quiet.id, "memory", {
      action: "add",
      scope: "workspace",
      content: "The Kestrel deal closes in March.",
    });
    expect(note.call.status, note.call.output).toBe("done");
    expect(note.call.output).toBe(
      "Saved to the person's memory: 33/2200 characters. This thread is private, so nothing is written from it to the workspace's memory, which everyone in the workspace reads. It was saved to the memory of the person who started this thread instead, which only the threads they start read.",
    );
    const place = await callTool(bb, quiet.id, "places", {
      action: "save",
      scope: "workspace",
      name: "kestrel-ledgers",
      machine: "shell",
      path: "/srv/kestrel-ledgers",
    });
    expect(place.call.status, place.call.output).toBe("done");
    expect(place.call.output).toContain("Saved to the person's memory (1 place)");
    expect(place.call.output).toContain(MOVED);
    expect((await memoryOf("jon", teamId)).notes).toBe("Deploys go out on Tuesdays.");
    expect((await memoryOf("jon", teamId)).places).toEqual([]);
    expect((await memoryOf("sawyer", own)).notes).toBe("The Kestrel deal closes in March.");
    expect((await memoryOf("sawyer", own)).places.map((one) => one.name)).toEqual([
      "kestrel-ledgers",
    ]);
    // Asked for the person's memory, it says nothing more than it did.
    const asked = await callTool(bb, quiet.id, "memory", {
      action: "add",
      scope: "person",
      content: "Prefers small commits.",
    });
    expect(asked.call.output).toBe("Saved to the person's memory: 56/2200 characters.");

    // Another person's thread does not read it, by its prompt, its tools or the door.
    const others = await said("jon", { text: "What do we know?" });
    const his = await shown("jon", others.id);
    expect(his).toContain("Deploys go out on Tuesdays.");
    expect(his).not.toContain("Kestrel");
    expect(his).not.toContain("kestrel");
    const listed = await callTool(bb, others.id, "places", { action: "list" }, "jon");
    expect(listed.call.output).not.toContain("kestrel");
    expect(
      await status("jon", "GET", `/api/v1/memory?workspaceId=${encodeURIComponent(own)}`),
    ).toBe(404);
    // The owner's other threads do, the ones everyone reads among them: it is his memory.
    const next = await said("sawyer", { text: "Where were we?" });
    const mine = await shown("sawyer", next.id);
    expect(mine).toContain("The Kestrel deal closes in March.");
    expect(mine).toContain("kestrel-ledgers [person]");

    // What the workspace's memory already holds is not changed or removed from a private thread,
    // and a rewrite meant for it does not replace the owner's notes.
    for (const args of [
      { action: "remove", match: "Tuesdays" },
      { action: "replace", match: "Tuesdays", content: "Deploys go out on Fridays." },
      { action: "rewrite", content: "Nothing." },
    ]) {
      const refused = await callTool(bb, quiet.id, "memory", { scope: "workspace", ...args });
      expect(refused.call.status, args.action).toBe("error");
      expect(refused.call.output).toContain(NOT_SHARED);
      expect(refused.call.output).toContain("cannot be changed or removed from here");
    }
    const kept = await callTool(bb, quiet.id, "places", {
      action: "remove",
      scope: "workspace",
      name: "kestrel-ledgers",
    });
    expect(kept.call.status).toBe("error");
    expect(kept.call.output).toContain(NOT_SHARED);
    expect((await memoryOf("jon", teamId)).notes).toBe("Deploys go out on Tuesdays.");
    expect((await memoryOf("sawyer", own)).notes).toContain("The Kestrel deal closes in March.");
    expect((await memoryOf("sawyer", own)).places).toHaveLength(1);

    // Someone the owner invited cannot have the owner's memory written, so nothing is saved.
    const guest = await callTool(
      bb,
      secret.id,
      "memory",
      { action: "add", scope: "workspace", content: "Maya knows about Kestrel." },
      "maya",
    );
    expect(guest.call.status).toBe("error");
    expect(guest.call.output).toContain(NOT_SHARED);
    expect(guest.call.output).toContain("someone else is asking. Nothing was saved.");
    expect((await memoryOf("jon", teamId)).notes).not.toContain("Maya");
    expect((await memoryOf("sawyer", own)).notes).not.toContain("Maya");

    // Made public later, nothing it wrote moves; what it writes from then on is the workspace's.
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${quiet.id}`, { private: false });
    expect((await memoryOf("jon", teamId)).notes).toBe("Deploys go out on Tuesdays.");
    expect((await memoryOf("jon", teamId)).places).toEqual([]);
    expect((await memoryOf("sawyer", own)).notes).toContain("The Kestrel deal closes in March.");
    const after = await callTool(bb, quiet.id, "memory", {
      action: "add",
      scope: "workspace",
      content: "Use pnpm.",
    });
    expect(after.call.output).toContain("Saved to the workspace's memory");
    expect(after.call.output).not.toContain("private");
    expect((await memoryOf("jon", teamId)).notes).toBe("Deploys go out on Tuesdays.\nUse pnpm.");
    // The echo model says a prompt section at a model's pace, and the memory section is long.
  }, 120_000);

  it("has its pages, panels, resources and sub-threads refused by its id", async () => {
    const doors = [
      `/api/v1/panels/${secret.id}`,
      `/api/v1/visuals/${secret.id}`,
      `/api/v1/resources/${secret.id}`,
      `/api/v1/resources/${secret.id}/owned`,
      `/api/v1/subthreads/${secret.id}`,
    ];
    for (const door of doors) {
      expect(await status("jon", "GET", door), door).toBe(404);
      expect(await status("maya", "GET", door), door).toBe(200);
      expect(await status("sawyer", "GET", door), door).toBe(200);
    }
  });
});
