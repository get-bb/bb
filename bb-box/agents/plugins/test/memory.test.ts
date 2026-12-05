import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type KeptPlace,
  type Memory,
  NOTES_LIMIT,
  PLACES_SHOWN,
} from "../memory/contract.ts";
import {
  byRecency,
  memoryText,
  placeLine,
  PRIVATE,
  searchPlaces,
  shownPlaces,
} from "../memory/prompt.ts";
import { memoryPlugin, OWNER_ONLY } from "../memory/server.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

type Scope = "person" | "workspace";
const at = (scope: Scope) => `/api/v1/memory?scope=${scope}`;

describe("memory and places", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [memoryPlugin]);
    await bb.person("maya");
    await bb.person("jon");
  });
  afterAll(() => bb.close());

  /** A memory: by default the one everyone shares. */
  const read = (user: string, scope: Scope = "workspace") =>
    bb.api<Memory>(user, "GET", at(scope));

  /** A server of its own: Sawyer, Maya and Jon on it, and nothing kept yet. */
  async function fresh(): Promise<void> {
    await bb.close();
    bb = await deployment({}, [memoryPlugin]);
    await bb.person("maya");
    await bb.person("jon");
  }
  /** A thread every member reads and writes in. */
  const shared = (user = "sawyer") => newThread(bb, user, { private: false });

  it("remembers a place for a person, which the next thread they start knows", async () => {
    const first = await shared();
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
    expect(call.output).toContain(
      "- bb-150k: ~/projects/bb-150k on bee; base main",
    );

    // With no scope named, the app is shown the one everyone shares; this was the person's.
    expect(
      (await bb.api<Memory>("sawyer", "GET", "/api/v1/memory")).places,
    ).toEqual([]);
    const mine = await read("sawyer", "person");
    expect(mine.scope).toBe("person");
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

    const second = await shared();
    const listed = await callTool(bb, second.id, "places", { action: "list" });
    expect(listed.call.status).toBe("done");
    expect(listed.call.output).toContain(
      "- bb-150k [person]: ~/projects/bb-150k on bee",
    );

    // The same name in another case is the same place, and only what is given changes.
    const changed = await callTool(bb, second.id, "places", {
      action: "save",
      scope: "person",
      name: "BB-150K",
      base: "develop",
      setup: "",
    });
    expect(changed.call.status).toBe("done");
    expect((await read("sawyer", "person")).places).toEqual([
      {
        name: "BB-150K",
        machine: "bee",
        path: "~/projects/bb-150k",
        base: "develop",
        touchedAt: expect.any(Number),
      },
    ]);
  });

  it("keeps everyone's places for everyone and a person's for that person", async () => {
    await fresh();
    const sawyers = await shared();
    const everyones = await callTool(bb, sawyers.id, "places", {
      action: "save",
      scope: "workspace",
      name: "tide-api",
      clone: "git@example.com:tidewater/api.git",
      base: "main",
    });
    expect(everyones.call.status).toBe("done");
    const own = await callTool(bb, sawyers.id, "places", {
      action: "save",
      scope: "person",
      name: "dotfiles",
      machine: "sawyers-laptop",
      path: "~/dotfiles",
    });
    expect(own.call.status).toBe("done");

    // Maya reads what everyone knows, and not what Sawyer keeps for himself: "person" is
    // always the caller's own.
    expect((await read("maya")).places.map((place) => place.name)).toEqual([
      "tide-api",
    ]);
    expect((await read("maya", "person")).places).toEqual([]);
    await bb.api("maya", "PUT", "/api/v1/memory/notes", {
      scope: "person",
      notes: "x",
    });
    expect((await read("sawyer", "person")).notes).toBe("");
    expect((await read("jon", "person")).notes).toBe("");
    expect(
      (await read("sawyer", "person")).places.map((place) => place.name),
    ).toContain("dotfiles");

    // In a thread Maya starts, "person" is Maya: Sawyer's memory is neither shown nor written.
    const mayas = await shared("maya");
    const hers = await callTool(
      bb,
      mayas.id,
      "places",
      {
        action: "save",
        scope: "person",
        name: "sketches",
        machine: "box",
        path: "/srv/sketches",
      },
      "maya",
    );
    expect(hers.call.status).toBe("done");
    const listed = await callTool(
      bb,
      mayas.id,
      "places",
      { action: "list" },
      "maya",
    );
    expect(listed.call.output).toContain("- tide-api [workspace]: clone from");
    expect(listed.call.output).toContain(
      "- sketches [person]: /srv/sketches on box",
    );
    expect(listed.call.output).not.toContain("dotfiles");
    expect((await read("maya", "person")).places).toHaveLength(1);
    expect(
      (await read("sawyer", "person")).places.map((place) => place.name),
    ).not.toContain("sketches");

    // And in the thread Sawyer started, which she reads, Maya asks nothing: only he writes in
    // it, so nothing of his is written at her asking.
    const refused = await bb.request(
      "maya",
      "POST",
      `/api/v1/threads/${sawyers.id}/messages`,
      {
        text: "/tool places {}",
        requestId: "maya-in-his",
      },
    );
    expect([
      refused.status,
      ((await refused.json()) as { error: string }).error,
    ]).toEqual([403, "Only Sawyer, who created this thread, can write in it."]);
  });

  it("lets a member's agent read everyone's memory and change only hers; the owner's agent changes it", async () => {
    await fresh();
    await bb.api("sawyer", "PUT", "/api/v1/memory/notes", {
      scope: "workspace",
      notes: "Team rule: branch from main.",
    });
    await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
      scope: "workspace",
      name: "tide-api",
      path: "/srv/tide",
    });
    const before = await read("sawyer");

    // In Maya's own thread, every write of everyone's memory and places is refused, in words.
    const mayas = await shared("maya");
    for (const [tool, args] of [
      [
        "memory",
        {
          action: "rewrite",
          scope: "workspace",
          content: "Maya replaced the notes.",
        },
      ],
      [
        "memory",
        { action: "add", scope: "workspace", content: "Maya's line." },
      ],
      [
        "memory",
        {
          action: "replace",
          scope: "workspace",
          match: "Team",
          content: "Maya's.",
        },
      ],
      ["memory", { action: "remove", scope: "workspace", match: "Team" }],
      [
        "places",
        {
          action: "save",
          scope: "workspace",
          name: "mayas",
          path: "/srv/maya",
        },
      ],
      ["places", { action: "remove", scope: "workspace", name: "tide-api" }],
    ] as const) {
      const done = await callTool(bb, mayas.id, tool, args, "maya");
      expect(
        [done.call.status, done.call.output],
        `${tool} ${args.action}`,
      ).toEqual(["error", OWNER_ONLY]);
    }
    expect(await read("sawyer")).toEqual(before);

    // She reads it, and writes her own.
    const listed = await callTool(
      bb,
      mayas.id,
      "places",
      { action: "list" },
      "maya",
    );
    expect(listed.call.output).toContain("tide-api");
    const hers = await callTool(
      bb,
      mayas.id,
      "memory",
      { action: "add", scope: "person", content: "Maya's own line." },
      "maya",
    );
    expect(hers.call.status, hers.call.output).toBe("done");
    expect((await read("maya", "person")).notes).toBe("Maya's own line.");

    // The owner's agent changes everyone's, as before.
    const sawyers = await shared();
    const his = await callTool(bb, sawyers.id, "memory", {
      action: "add",
      scope: "workspace",
      content: "Sawyer's line.",
    });
    expect(his.call.status, his.call.output).toBe("done");
    expect((await read("sawyer")).notes).toContain("Sawyer's line.");
  });

  it("takes the one memory a write can mean when no scope is given, and asks where there are two", async () => {
    // In a private thread only the person's memory can be written.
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
    expect(await read("jon", "person")).toMatchObject({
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
    expect((await read("jon", "person")).places).toEqual([]);

    // In a thread everyone reads there are two, so it is asked for, and nothing is written.
    await fresh();
    const open = await shared();
    for (const [tool, args] of [
      ["places", { action: "save", name: "ambiguous", path: "/srv/ambiguous" }],
      ["places", { action: "remove", name: "ambiguous" }],
      ["memory", { action: "add", content: "Ambiguous." }],
    ] as const) {
      const asked = await callTool(bb, open.id, tool, args);
      expect(asked.call.status).toBe("error");
      expect(asked.call.output).toContain(
        `"${args.action}" needs a scope here`,
      );
    }
    expect(await read("sawyer")).toMatchObject({ notes: "", places: [] });
    expect((await read("sawyer", "person")).notes).not.toContain("Ambiguous");

    // A private thread writes only the person's memory, so that is the one meant.
    const quiet = await newThread(bb, "sawyer");
    const kept = await callTool(bb, quiet.id, "memory", {
      action: "add",
      content: "Quietly.",
    });
    expect(kept.call.status, kept.call.output).toBe("done");
    expect(kept.call.output).toBe(
      `Saved to the person's memory: ${(await read("sawyer", "person")).notes.length}/${NOTES_LIMIT} characters.`,
    );
    expect((await read("sawyer", "person")).notes).toContain("Quietly.");
    expect((await read("sawyer")).notes).toBe("");
  });

  it("round-trips notes, a line at a time and as a whole", async () => {
    await fresh();
    const thread = await shared();
    const note = (args: Record<string, unknown>) =>
      callTool(bb, thread.id, "memory", { scope: "workspace", ...args });

    const added = await note({ action: "add", content: "Branch from main." });
    expect(added.call.status).toBe("done");
    expect(added.call.output).toContain(`17/${NOTES_LIMIT} characters`);
    await note({ action: "add", content: "Use  npm,\nnot yarn." });
    expect((await read("maya")).notes).toBe(
      "Branch from main.\nUse npm, not yarn.",
    );

    await note({ action: "replace", match: "npm", content: "Use pnpm." });
    const missing = await note({ action: "remove", match: "yarn" });
    expect(missing.call.status).toBe("error");
    expect(missing.call.output).toContain('No line contains "yarn"');
    await note({ action: "remove", match: "Branch" });
    expect((await read("sawyer")).notes).toBe("Use pnpm.");

    // The owner edits the same text in the app, and the agent's next edit starts from theirs.
    const edited = await bb.api<Memory>(
      "sawyer",
      "PUT",
      "/api/v1/memory/notes",
      {
        notes: "Use pnpm.\nReviews go to Maya.\n",
      },
    );
    expect(edited.notes).toBe("Use pnpm.\nReviews go to Maya.");
    await note({ action: "rewrite", content: "Use pnpm. Reviews go to Maya." });
    expect((await read("sawyer")).notes).toBe("Use pnpm. Reviews go to Maya.");
  });

  it("refuses notes over their cap, says what it is, and keeps any number of places", async () => {
    await fresh();
    const thread = await shared();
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
      notes: "x".repeat(NOTES_LIMIT + 1),
    });
    expect(over.status).toBe(409);
    expect((await read("sawyer")).notes).toBe("");

    // Places have no cap.
    for (let index = 0; index < 35; index++) {
      await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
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
    expect(more.call.output).toContain(
      "Saved to the workspace's memory (36 places)",
    );
    expect((await read("sawyer")).places).toHaveLength(36);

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
      name: "n".repeat(61),
      path: "/srv/n",
    });
    expect(wide.status).toBe(400);
  });

  it("shows the places used most lately, says how many it leaves out, and finds those", async () => {
    await fresh();
    const thread = await shared();
    const save = (name: string, fields: object = {}) =>
      bb.api<Memory>("sawyer", "PUT", "/api/v1/memory/places", {
        name,
        path: `/srv/${name}`,
        ...fields,
      });
    await save("lighthouse", {
      machine: "harbor",
      notes: "the old lamp controller",
    });
    for (let index = 0; index < PLACES_SHOWN + 4; index++)
      await save(`repo-${index}`);
    const prompt = async () =>
      memoryText({ workspace: await read("sawyer"), person: null });

    // The oldest are kept and not shown, and the prompt says how many and how to find them.
    const before = await prompt();
    expect(before).toContain(
      `Places you know (the ${PLACES_SHOWN} saved or used most lately; 5 older ones are not shown: find them with the \`places\` tool's "search" action, or "list" for all):`,
    );
    expect(before).not.toContain("- lighthouse:");
    expect(before).not.toContain("- repo-0:");
    expect(before).toContain(`- repo-${PLACES_SHOWN + 3}:`);

    // Search finds one the prompt leaves out, by any of the fields it looks in.
    for (const query of [
      "lighthouse",
      "HARBOR",
      "lamp controller",
      "/srv/lighthouse",
    ]) {
      const found = await callTool(bb, thread.id, "places", {
        action: "search",
        query,
      });
      expect(found.call.status, found.call.output).toBe("done");
      // In a thread everyone reads there are two memories, so each place says whose it is.
      expect(found.call.output).toContain(
        "- lighthouse [workspace]: /srv/lighthouse on harbor; note: the old lamp controller",
      );
      expect(found.call.output).not.toContain("repo-");
    }
    const none = await callTool(bb, thread.id, "places", {
      action: "search",
      query: "zeppelin",
    });
    expect(none.call.output).toContain("No place has any of those words");
    const empty = await callTool(bb, thread.id, "places", {
      action: "search",
      query: " ",
    });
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
    expect(after).toContain(
      "- lighthouse: /srv/lighthouse on harbor; base main",
    );
    expect(after).toContain("5 older ones are not shown");
    expect(after).not.toContain("- repo-0:");
    expect(after).not.toContain("- repo-4:");
    expect(after).toContain("- repo-5:");
  });

  it("forgets a place when asked, by the agent or by a person", async () => {
    await fresh();
    const thread = await shared();
    for (const name of ["alpha", "beta"]) {
      await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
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

    // Everyone's places are the owner's to forget by hand: a member is refused.
    const refused = await bb.request(
      "maya",
      "DELETE",
      "/api/v1/memory/places/beta",
    );
    expect(refused.status).toBe(403);
    const left = await bb.api<Memory>(
      "sawyer",
      "DELETE",
      "/api/v1/memory/places/beta",
    );
    expect(left.places).toEqual([]);
    const gone = await bb.request(
      "sawyer",
      "DELETE",
      "/api/v1/memory/places/beta",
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
    expect(
      placeLine({
        name: "api",
        clone: "git@example.com:api.git",
        notes: "slow tests",
      }),
    ).toBe("- api: clone from git@example.com:api.git; note: slow tests");
  });

  it("shows one memory where no person started the thread, with what to do with places", () => {
    const text = memoryText({
      workspace: { notes: "Use pnpm.", places: [bb150k] },
      person: null,
    });
    expect(text).toContain(
      `The workspace's notes (9/${NOTES_LIMIT} characters):\nUse pnpm.`,
    );
    expect(text).toContain(
      "- bb-150k: ~/projects/bb-150k on bee; base main; setup: pnpm install",
    );
    expect(text).not.toContain("[workspace]");
    // What the agent is told to do with places.
    expect(text).toContain(
      "When you do not know where something lives, do not guess.",
    );
    expect(text).toContain("do not go searching the rest of a machine for it");
    expect(text).toContain("offer the places and machines you know as choices");
    expect(text).toContain("save the answer as a place");
    expect(text).toContain(
      "Never work on a machine that has someone's own things on it, such as a person's computer, unless one of your places",
    );
  });

  it("shows the shared one and the starter's, and says whose each place is", () => {
    const text = memoryText({
      workspace: {
        notes: "",
        places: [{ name: "api", clone: "git@example.com:api.git" }],
      },
      person: { notes: "Prefers small commits.", places: [bb150k] },
    });
    expect(text).toContain(
      `The workspace's notes (0/${NOTES_LIMIT} characters):\n(Nothing saved`,
    );
    expect(text).toContain(
      `Notes of the person who started this thread (22/${NOTES_LIMIT} characters):\nPrefers small commits.`,
    );
    expect(text).toContain(
      "- api [workspace]: clone from git@example.com:api.git",
    );
    expect(text).toContain("- bb-150k [person]: ~/projects/bb-150k on bee");
  });

  it("tells a private thread that it reads the workspace's memory and writes only the person's", () => {
    const documents = {
      workspace: { notes: "Use pnpm.", places: [] },
      person: { notes: "Prefers small commits.", places: [] },
    };
    const told = memoryText({ ...documents, private: true });
    expect(told).toContain(PRIVATE);
    expect(told).toContain(
      'A note or a place you save with scope "workspace" is saved to the memory of the person who started this thread instead',
    );
    // It still reads both.
    expect(told).toContain("Use pnpm.");
    expect(told).toContain("Prefers small commits.");
    // A thread everyone reads is told nothing of it, and where no person started the thread
    // there is nobody's memory to write instead, so nothing to say.
    expect(memoryText(documents)).not.toContain("private");
    expect(memoryText({ ...documents, private: false })).not.toContain(
      "private",
    );
    expect(
      memoryText({
        workspace: documents.workspace,
        person: null,
        private: true,
      }),
    ).not.toContain("private");
  });

  it("has only the workspace's where no person started the thread", () => {
    const text = memoryText({
      workspace: { notes: "", places: [] },
      person: null,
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
    });
    expect(text).toContain("Places you know:\n- repo-0:");
    expect(text).toContain(`- repo-${PLACES_SHOWN - 1}:`);
    expect(text).not.toContain("not shown:");
  });

  it("shows only the most recent places across both memories, in the order they are kept", () => {
    // The workspace's are older than the person's, except one used a moment ago.
    const workspace = many(15).map((place) => ({
      ...place,
      name: `w-${place.name}`,
    }));
    workspace[2] = { ...workspace[2]!, touchedAt: 9_000 };
    const person = many(15).map((place) => ({
      ...place,
      touchedAt: place.touchedAt! + 100,
    }));
    const text = memoryText({
      workspace: { notes: "", places: workspace },
      person: { notes: "", places: person },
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
    expect(text).toContain(
      "Only the most recently saved or used are listed below",
    );
    expect(text).toContain("Search your places first");
    expect(text).not.toContain("at most 30");
  });

  it("counts places with no time as older than any with one, the later in the list newer", () => {
    const legacy: KeptPlace[] = [
      { name: "a", path: "/a" },
      { name: "b", path: "/b" },
    ];
    const places = [...legacy, { name: "c", path: "/c", touchedAt: 5 }].map(
      (place) => ({ place }),
    );
    expect(byRecency(places).map(({ place }) => place.name)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(shownPlaces(places, 2).shown.map(({ place }) => place.name)).toEqual(
      ["b", "c"],
    );
    expect(shownPlaces(places, 2).hidden).toBe(1);
    // Using one that is already shown leaves the prompt as it was.
    const used: KeptPlace[] = [...many(PLACES_SHOWN + 2)];
    const again = used.map((place, index) =>
      index === 5 ? { ...place, touchedAt: 99_999 } : place,
    );
    expect(memoryText({ workspace: { notes: "", places: again } })).toBe(
      memoryText({ workspace: { notes: "", places: used } }),
    );
  });

  it("searches by any of the words, those with the most first", () => {
    const places = [
      {
        name: "bb",
        path: "/home/me/projects/bb",
        machine: "bee",
        touchedAt: 3,
      },
      {
        name: "bb-ios",
        path: "/Users/me/bb",
        machine: "macbook",
        notes: "iOS sim",
        touchedAt: 1,
      },
      {
        name: "site",
        clone: "git@example.com:site.git",
        setup: "bb install",
        touchedAt: 2,
      },
    ].map((place) => ({ place }));
    const names = (query: string) =>
      searchPlaces(places, query).map(({ place }) => place.name);
    expect(names("bb")).toEqual(["bb", "bb-ios"]);
    expect(names("bb ios")).toEqual(["bb-ios", "bb"]);
    expect(names("EXAMPLE.com")).toEqual(["site"]);
    // Setup and base are not looked in.
    expect(names("install")).toEqual([]);
    expect(names("  ")).toEqual([]);
  });

  it("says the same thing twice for the same documents", () => {
    const input = { workspace: { notes: "Use pnpm.", places: [bb150k] } };
    expect(memoryText(input)).toBe(memoryText(structuredClone(input)));
  });
});
