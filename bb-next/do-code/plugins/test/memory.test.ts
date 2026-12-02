import { personalWorkspaceId } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type KeptPlace, type Memory, NOTES_LIMIT, PLACES_SHOWN } from "../memory/contract.ts";
import {
  byRecency,
  memoryText,
  placeLine,
  PRIVATE,
  searchPlaces,
  shownPlaces,
} from "../memory/prompt.ts";
import { memoryPlugin } from "../memory/server.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

const at = (workspaceId: string) => `/api/v1/memory?workspaceId=${encodeURIComponent(workspaceId)}`;

describe("memory and places", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [memoryPlugin]);
    await bb.person("maya");
    await bb.person("jon");
  });
  afterAll(() => bb.close());

  const read = (user: string, workspaceId: string) => bb.api<Memory>(user, "GET", at(workspaceId));

  /** A team of sawyer's that maya has joined. */
  async function team(name: string): Promise<string> {
    const made = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name });
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${made.id}/invitations`,
      { who: ["maya@example.com"] },
    );
    const key = sent.invitations[0]!.link.split("/").at(-1)!;
    await bb.api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`);
    return made.id;
  }

  it("remembers a place for a person, which the next thread they start knows", async () => {
    const first = await newThread(bb);
    const { call } = await callTool(bb, first.id, "places", {
      action: "save",
      scope: "person",
      name: "bb-150k",
      machine: "bee",
      path: "~/projects/bb-150k",
      base: "main",
      setup: "pnpm install",
    });
    expect(call.status).toBe("done");
    expect(call.output).toContain("- bb-150k: ~/projects/bb-150k on bee; base main");

    // With no workspace named, the app is shown the person's own.
    const mine = await bb.api<Memory>("sawyer", "GET", "/api/v1/memory");
    expect(mine.workspaceId).toBe(personalWorkspaceId("sawyer"));
    expect(mine.places).toEqual([
      {
        name: "bb-150k",
        machine: "bee",
        path: "~/projects/bb-150k",
        base: "main",
        setup: "pnpm install",
        touchedAt: expect.any(Number),
      },
    ]);

    const second = await newThread(bb);
    const listed = await callTool(bb, second.id, "places", { action: "list" });
    expect(listed.call.status).toBe("done");
    expect(listed.call.output).toContain("- bb-150k: ~/projects/bb-150k on bee");

    // The same name in another case is the same place, and only what is given changes.
    const changed = await callTool(bb, second.id, "places", {
      action: "save",
      scope: "workspace",
      name: "BB-150K",
      base: "develop",
      setup: "",
    });
    expect(changed.call.status).toBe("done");
    expect((await read("sawyer", personalWorkspaceId("sawyer"))).places).toEqual([
      {
        name: "BB-150K",
        machine: "bee",
        path: "~/projects/bb-150k",
        base: "develop",
        touchedAt: expect.any(Number),
      },
    ]);
  });

  it("keeps a team's places for the team and a person's for that person", async () => {
    const teamId = await team("Tidewater");
    const sawyers = await newThread(bb, "sawyer", { workspaceId: teamId });
    const shared = await callTool(bb, sawyers.id, "places", {
      action: "save",
      scope: "workspace",
      name: "tide-api",
      clone: "git@example.com:tidewater/api.git",
      base: "main",
    });
    expect(shared.call.status).toBe("done");
    const own = await callTool(bb, sawyers.id, "places", {
      action: "save",
      scope: "person",
      name: "dotfiles",
      machine: "sawyers-laptop",
      path: "~/dotfiles",
    });
    expect(own.call.status).toBe("done");

    // Maya is in the team: she reads what the team knows, and not what Sawyer keeps for himself.
    expect((await read("maya", teamId)).places.map((place) => place.name)).toEqual(["tide-api"]);
    const personal = personalWorkspaceId("sawyer");
    expect((await bb.request("maya", "GET", at(personal))).status).toBe(404);
    expect(
      (
        await bb.request("maya", "PUT", "/api/v1/memory/notes", {
          workspaceId: personal,
          notes: "x",
        })
      ).status,
    ).toBe(404);
    expect((await bb.request("jon", "GET", at(teamId))).status).toBe(404);
    expect((await read("sawyer", personal)).places.map((place) => place.name)).toContain(
      "dotfiles",
    );

    // In a thread Maya starts, "person" is Maya: Sawyer's memory is neither shown nor written.
    const mayas = await newThread(bb, "maya", { workspaceId: teamId });
    const hers = await callTool(
      bb,
      mayas.id,
      "places",
      { action: "save", scope: "person", name: "sketches", machine: "box", path: "/srv/sketches" },
      "maya",
    );
    expect(hers.call.status).toBe("done");
    const listed = await callTool(bb, mayas.id, "places", { action: "list" }, "maya");
    expect(listed.call.output).toContain("- tide-api [workspace]: clone from");
    expect(listed.call.output).toContain("- sketches [person]: /srv/sketches on box");
    expect(listed.call.output).not.toContain("dotfiles");
    expect((await read("maya", personalWorkspaceId("maya"))).places).toHaveLength(1);
    expect((await read("sawyer", personal)).places.map((place) => place.name)).not.toContain(
      "sketches",
    );

    // And in the thread Sawyer started, Maya asking does not change what is his.
    await bb.api("sawyer", "POST", `/api/v1/threads/${sawyers.id}/collaborators`, {
      userId: "maya",
    });
    const refused = await callTool(
      bb,
      sawyers.id,
      "places",
      { action: "save", scope: "person", name: "trap", machine: "sawyers-laptop", path: "/" },
      "maya",
    );
    expect(refused.call.status).toBe("error");
    expect(refused.call.output).toContain("belongs to the person who started this thread");
    expect((await read("sawyer", personal)).places.map((place) => place.name)).not.toContain(
      "trap",
    );
  });

  it("takes the one memory a write can mean when no scope is given, and asks in a team", async () => {
    // In a personal workspace both scopes are the person's memory.
    const own = personalWorkspaceId("jon");
    const mine = await newThread(bb, "jon");
    const place = await callTool(
      bb,
      mine.id,
      "places",
      { action: "save", name: "garden", machine: "pi", path: "/srv/garden" },
      "jon",
    );
    expect(place.call.status, place.call.output).toBe("done");
    expect(place.call.output).toContain("Saved to the person's memory");
    const note = await callTool(
      bb,
      mine.id,
      "memory",
      { action: "add", content: "Waters on Sundays." },
      "jon",
    );
    expect(note.call.status, note.call.output).toBe("done");
    expect(await read("jon", own)).toMatchObject({
      notes: "Waters on Sundays.",
      places: [{ name: "garden", machine: "pi", path: "/srv/garden" }],
    });
    const removed = await callTool(
      bb,
      mine.id,
      "places",
      { action: "remove", name: "garden" },
      "jon",
    );
    expect(removed.call.status, removed.call.output).toBe("done");
    expect((await read("jon", own)).places).toEqual([]);

    // In a team there are two, so it is asked for, and nothing is written.
    const teamId = await team("Undecided");
    const shared = await newThread(bb, "sawyer", { workspaceId: teamId });
    for (const [tool, args] of [
      ["places", { action: "save", name: "ambiguous", path: "/srv/ambiguous" }],
      ["places", { action: "remove", name: "ambiguous" }],
      ["memory", { action: "add", content: "Ambiguous." }],
    ] as const) {
      const asked = await callTool(bb, shared.id, tool, args);
      expect(asked.call.status).toBe("error");
      expect(asked.call.output).toContain(`"${args.action}" needs a scope in this workspace`);
    }
    expect(await read("sawyer", teamId)).toMatchObject({ notes: "", places: [] });
    expect((await read("sawyer", personalWorkspaceId("sawyer"))).notes).not.toContain("Ambiguous");

    // A private thread in a team writes only the person's memory, so that is the one meant.
    const quiet = await newThread(bb, "sawyer", { workspaceId: teamId, private: true });
    const kept = await callTool(bb, quiet.id, "memory", { action: "add", content: "Quietly." });
    expect(kept.call.status, kept.call.output).toBe("done");
    expect(kept.call.output).toBe(
      `Saved to the person's memory: ${(await read("sawyer", personalWorkspaceId("sawyer"))).notes.length}/${NOTES_LIMIT} characters.`,
    );
    expect((await read("sawyer", personalWorkspaceId("sawyer"))).notes).toContain("Quietly.");
    expect((await read("sawyer", teamId)).notes).toBe("");
  });

  it("round-trips notes, a line at a time and as a whole", async () => {
    const teamId = await team("Notebook");
    const thread = await newThread(bb, "sawyer", { workspaceId: teamId });
    const note = (args: Record<string, unknown>) =>
      callTool(bb, thread.id, "memory", { scope: "workspace", ...args });

    const added = await note({ action: "add", content: "Branch from main." });
    expect(added.call.status).toBe("done");
    expect(added.call.output).toContain(`17/${NOTES_LIMIT} characters`);
    await note({ action: "add", content: "Use  npm,\nnot yarn." });
    expect((await read("maya", teamId)).notes).toBe("Branch from main.\nUse npm, not yarn.");

    await note({ action: "replace", match: "npm", content: "Use pnpm." });
    const missing = await note({ action: "remove", match: "yarn" });
    expect(missing.call.status).toBe("error");
    expect(missing.call.output).toContain('No line contains "yarn"');
    await note({ action: "remove", match: "Branch" });
    expect((await read("sawyer", teamId)).notes).toBe("Use pnpm.");

    // A person edits the same text in the app, and the agent's next edit starts from theirs.
    const edited = await bb.api<Memory>("maya", "PUT", "/api/v1/memory/notes", {
      workspaceId: teamId,
      notes: "Use pnpm.\nReviews go to Maya.\n",
    });
    expect(edited.notes).toBe("Use pnpm.\nReviews go to Maya.");
    await note({ action: "rewrite", content: "Use pnpm. Reviews go to Maya." });
    expect((await read("sawyer", teamId)).notes).toBe("Use pnpm. Reviews go to Maya.");
  });

  it("refuses notes over their cap, says what it is, and keeps any number of places", async () => {
    const teamId = await team("Brimful");
    const thread = await newThread(bb, "sawyer", { workspaceId: teamId });
    const long = await callTool(bb, thread.id, "memory", {
      action: "rewrite",
      scope: "workspace",
      content: "x".repeat(NOTES_LIMIT + 1),
    });
    expect(long.call.status).toBe("error");
    expect(long.call.output).toContain(
      `${NOTES_LIMIT + 1} characters; the limit is ${NOTES_LIMIT}`,
    );
    const over = await bb.request("sawyer", "PUT", "/api/v1/memory/notes", {
      workspaceId: teamId,
      notes: "x".repeat(NOTES_LIMIT + 1),
    });
    expect(over.status).toBe(409);
    expect((await read("sawyer", teamId)).notes).toBe("");

    // Places have no cap.
    for (let index = 0; index < 35; index++) {
      await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
        workspaceId: teamId,
        name: `repo-${index}`,
        path: `/srv/repo-${index}`,
      });
    }
    const more = await callTool(bb, thread.id, "places", {
      action: "save",
      scope: "workspace",
      name: "one-more",
      path: "/srv/more",
    });
    expect(more.call.status, more.call.output).toBe("done");
    expect(more.call.output).toContain("Saved to the workspace's memory (36 places)");
    expect((await read("sawyer", teamId)).places).toHaveLength(36);

    // A place has to say where it is, and a field has a length.
    const nowhere = await callTool(bb, thread.id, "places", {
      action: "save",
      scope: "workspace",
      name: "nowhere",
      base: "main",
    });
    expect(nowhere.call.status).toBe("error");
    expect(nowhere.call.output).toContain("has to say where it is");
    const wide = await bb.request("sawyer", "PUT", "/api/v1/memory/places", {
      workspaceId: teamId,
      name: "n".repeat(61),
      path: "/srv/n",
    });
    expect(wide.status).toBe(400);
  });

  it("shows the places used most lately, says how many it leaves out, and finds those", async () => {
    const teamId = await team("Sprawling");
    const thread = await newThread(bb, "sawyer", { workspaceId: teamId });
    const save = (name: string, fields: object = {}) =>
      bb.api<Memory>("sawyer", "PUT", "/api/v1/memory/places", {
        workspaceId: teamId,
        name,
        path: `/srv/${name}`,
        ...fields,
      });
    await save("lighthouse", { machine: "harbor", notes: "the old lamp controller" });
    for (let index = 0; index < PLACES_SHOWN + 4; index++) await save(`repo-${index}`);
    const prompt = async () =>
      memoryText({ workspace: await read("sawyer", teamId), personal: false, person: null });

    // The oldest are kept and not shown, and the prompt says how many and how to find them.
    const before = await prompt();
    expect(before).toContain(
      `Places you know (the ${PLACES_SHOWN} saved or used most lately; 5 older ones are not shown: find them with the \`places\` tool's "search" action, or "list" for all):`,
    );
    expect(before).not.toContain("- lighthouse:");
    expect(before).not.toContain("- repo-0:");
    expect(before).toContain(`- repo-${PLACES_SHOWN + 3}:`);

    // Search finds one the prompt leaves out, by any of the fields it looks in.
    for (const query of ["lighthouse", "HARBOR", "lamp controller", "/srv/lighthouse"]) {
      const found = await callTool(bb, thread.id, "places", { action: "search", query });
      expect(found.call.status, found.call.output).toBe("done");
      // In a team thread there are two memories, so each place says whose it is.
      expect(found.call.output).toContain(
        "- lighthouse [workspace]: /srv/lighthouse on harbor; note: the old lamp controller",
      );
      expect(found.call.output).not.toContain("repo-");
    }
    const none = await callTool(bb, thread.id, "places", { action: "search", query: "zeppelin" });
    expect(none.call.output).toContain("No place has any of those words");
    const empty = await callTool(bb, thread.id, "places", { action: "search", query: " " });
    expect(empty.call.status).toBe("error");
    // List still shows every place, newest first.
    const all = await callTool(bb, thread.id, "places", { action: "list" });
    const names = String(all.call.output)
      .split("\n")
      .filter((line) => line.includes(" [workspace]:"))
      .map((line) => line.slice(2, line.indexOf(" [workspace]:")));
    expect(names).toHaveLength(PLACES_SHOWN + 5);
    expect(names[0]).toBe(`repo-${PLACES_SHOWN + 3}`);
    expect(names.at(-1)).toBe("lighthouse");

    // Changing a place makes it recent, and so shown again.
    await new Promise((done) => setTimeout(done, 5));
    const changed = await callTool(bb, thread.id, "places", {
      action: "save",
      scope: "workspace",
      name: "lighthouse",
      base: "main",
    });
    expect(changed.call.status, changed.call.output).toBe("done");
    const after = await prompt();
    expect(after).toContain("- lighthouse: /srv/lighthouse on harbor; base main");
    expect(after).toContain("5 older ones are not shown");
    expect(after).not.toContain("- repo-0:");
    expect(after).not.toContain("- repo-4:");
    expect(after).toContain("- repo-5:");
  });

  it("forgets a place when asked, by the agent or by a person", async () => {
    const teamId = await team("Forgetful");
    const thread = await newThread(bb, "sawyer", { workspaceId: teamId });
    for (const name of ["alpha", "beta"]) {
      await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
        workspaceId: teamId,
        name,
        path: `/srv/${name}`,
      });
    }
    const removed = await callTool(bb, thread.id, "places", {
      action: "remove",
      scope: "workspace",
      name: "ALPHA",
    });
    expect(removed.call.status).toBe("done");
    expect(removed.call.output).toContain("which now holds 1 place.");
    const again = await callTool(bb, thread.id, "places", {
      action: "remove",
      scope: "workspace",
      name: "alpha",
    });
    expect(again.call.status).toBe("error");
    expect(again.call.output).toContain('no place called "alpha"');

    const left = await bb.api<Memory>(
      "maya",
      "DELETE",
      `/api/v1/memory/places/beta?workspaceId=${teamId}`,
    );
    expect(left.places).toEqual([]);
    const gone = await bb.request(
      "maya",
      "DELETE",
      `/api/v1/memory/places/beta?workspaceId=${teamId}`,
    );
    expect(gone.status).toBe(404);
  });
});

describe("the memory section of the prompt", () => {
  const bb150k = {
    name: "bb-150k",
    machine: "bee",
    path: "~/projects/bb-150k",
    base: "main",
    setup: "pnpm install",
  };

  it("lists a place on one line", () => {
    expect(placeLine(bb150k)).toBe(
      "- bb-150k: ~/projects/bb-150k on bee; base main; setup: pnpm install",
    );
    expect(placeLine({ name: "api", clone: "git@example.com:api.git", notes: "slow tests" })).toBe(
      "- api: clone from git@example.com:api.git; note: slow tests",
    );
  });

  it("shows one memory in a personal workspace", () => {
    const text = memoryText({
      workspace: { notes: "Use pnpm.", places: [bb150k] },
      personal: true,
    });
    expect(text).toContain("there is one memory, the person's");
    expect(text).toContain(`Notes (9/${NOTES_LIMIT} characters):\nUse pnpm.`);
    expect(text).toContain("- bb-150k: ~/projects/bb-150k on bee; base main; setup: pnpm install");
    expect(text).not.toContain("[person]");
    // What the agent is told to do with places.
    expect(text).toContain("When you do not know where something lives, do not guess.");
    expect(text).toContain("do not go searching the rest of a machine for it");
    expect(text).toContain("offer the places and machines you know as choices");
    expect(text).toContain("save the answer as a place");
    expect(text).toContain(
      "Never work on a machine that has someone's own things on it, such as a person's computer, unless one of your places",
    );
  });

  it("shows the workspace's and the starter's in a team, and says whose each place is", () => {
    const text = memoryText({
      workspace: { notes: "", places: [{ name: "api", clone: "git@example.com:api.git" }] },
      person: { notes: "Prefers small commits.", places: [bb150k] },
      personal: false,
    });
    expect(text).toContain(`The workspace's notes (0/${NOTES_LIMIT} characters):\n(Nothing saved`);
    expect(text).toContain(
      `Notes of the person who started this thread (22/${NOTES_LIMIT} characters):\nPrefers small commits.`,
    );
    expect(text).toContain("- api [workspace]: clone from git@example.com:api.git");
    expect(text).toContain("- bb-150k [person]: ~/projects/bb-150k on bee");
  });

  it("tells a private thread that it reads the workspace's memory and writes only the person's", () => {
    const documents = {
      workspace: { notes: "Use pnpm.", places: [] },
      person: { notes: "Prefers small commits.", places: [] },
    };
    const told = memoryText({ ...documents, personal: false, private: true });
    expect(told).toContain(PRIVATE);
    expect(told).toContain(
      'A note or a place you save with scope "workspace" is saved to the memory of the person who started this thread instead',
    );
    // It still reads both.
    expect(told).toContain("Use pnpm.");
    expect(told).toContain("Prefers small commits.");
    // A thread everyone reads is told nothing of it, and where there is one memory there is
    // nothing to say: a private thread in a personal workspace writes the person's anyway.
    expect(memoryText({ ...documents, personal: false })).not.toContain("private");
    expect(memoryText({ ...documents, personal: false, private: false })).not.toContain("private");
    expect(
      memoryText({ workspace: documents.person, personal: true, private: true }),
    ).not.toContain("private");
  });

  it("has only the workspace's where no person started the thread", () => {
    const text = memoryText({
      workspace: { notes: "", places: [] },
      person: null,
      personal: false,
    });
    expect(text).toContain("No person started this thread");
    expect(text).not.toContain("Notes of the person");
    expect(text).toContain("Places you know: none yet.");
  });

  const many = (count: number): KeptPlace[] =>
    Array.from({ length: count }, (_, index) => ({
      name: `repo-${index}`,
      path: `/srv/repo-${index}`,
      touchedAt: 1_000 + index,
    }));

  it("shows every place while there are few, with nothing said of more", () => {
    const text = memoryText({
      workspace: { notes: "", places: many(PLACES_SHOWN) },
      personal: true,
    });
    expect(text).toContain("Places you know:\n- repo-0:");
    expect(text).toContain(`- repo-${PLACES_SHOWN - 1}:`);
    expect(text).not.toContain("not shown:");
  });

  it("shows only the most recent places across both memories, in the order they are kept", () => {
    // The workspace's are older than the person's, except one used a moment ago.
    const workspace = many(15).map((place) => ({ ...place, name: `w-${place.name}` }));
    workspace[2] = { ...workspace[2]!, touchedAt: 9_000 };
    const person = many(15).map((place) => ({ ...place, touchedAt: place.touchedAt! + 100 }));
    const text = memoryText({
      workspace: { notes: "", places: workspace },
      person: { notes: "", places: person },
      personal: false,
    });
    expect(text).toContain(
      `Places you know (the ${PLACES_SHOWN} saved or used most lately; 10 older ones are not shown`,
    );
    const listed = text
      .split("\n")
      .filter((line) => line.startsWith("- ") && line.includes("repo-"))
      .map((line) => line.slice(2, line.indexOf(":")));
    expect(listed).toEqual([
      "w-repo-2 [workspace]",
      "w-repo-11 [workspace]",
      "w-repo-12 [workspace]",
      "w-repo-13 [workspace]",
      "w-repo-14 [workspace]",
      ...person.map((place) => `${place.name} [person]`),
    ]);
    // The places teaching says there is no limit, older ones are left out, and to search first.
    expect(text).toContain("There is no limit on places");
    expect(text).toContain("Only the most recently saved or used are listed below");
    expect(text).toContain("Search your places first");
    expect(text).not.toContain("at most 30");
  });

  it("counts places with no time as older than any with one, the later in the list newer", () => {
    const legacy: KeptPlace[] = [
      { name: "a", path: "/a" },
      { name: "b", path: "/b" },
    ];
    const places = [...legacy, { name: "c", path: "/c", touchedAt: 5 }].map((place) => ({ place }));
    expect(byRecency(places).map(({ place }) => place.name)).toEqual(["c", "b", "a"]);
    expect(shownPlaces(places, 2).shown.map(({ place }) => place.name)).toEqual(["b", "c"]);
    expect(shownPlaces(places, 2).hidden).toBe(1);
    // Using one that is already shown leaves the prompt as it was.
    const used: KeptPlace[] = [...many(PLACES_SHOWN + 2)];
    const again = used.map((place, index) =>
      index === 5 ? { ...place, touchedAt: 99_999 } : place,
    );
    expect(memoryText({ workspace: { notes: "", places: again }, personal: true })).toBe(
      memoryText({ workspace: { notes: "", places: used }, personal: true }),
    );
  });

  it("searches by any of the words, those with the most first", () => {
    const places = [
      { name: "bb", path: "/home/me/projects/bb", machine: "bee", touchedAt: 3 },
      { name: "bb-ios", path: "/Users/me/bb", machine: "macbook", notes: "iOS sim", touchedAt: 1 },
      { name: "site", clone: "git@example.com:site.git", setup: "bb install", touchedAt: 2 },
    ].map((place) => ({ place }));
    const names = (query: string) => searchPlaces(places, query).map(({ place }) => place.name);
    expect(names("bb")).toEqual(["bb", "bb-ios"]);
    expect(names("bb ios")).toEqual(["bb-ios", "bb"]);
    expect(names("EXAMPLE.com")).toEqual(["site"]);
    // Setup and base are not looked in.
    expect(names("install")).toEqual([]);
    expect(names("  ")).toEqual([]);
  });

  it("says the same thing twice for the same documents", () => {
    const input = { workspace: { notes: "Use pnpm.", places: [bb150k] }, personal: true };
    expect(memoryText(input)).toBe(memoryText(structuredClone(input)));
  });
});
