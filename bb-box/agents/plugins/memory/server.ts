import {
  type Caller,
  definePlugin,
  deny,
  doc,
  fail,
  type FailureCode,
  type ServerApi,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import { machines } from "../machines/contract.ts";
import {
  type KeptPlace,
  type Memory,
  memory,
  type MemoryDoc,
  NOTES_LIMIT,
  type Place,
  PLACE_FIELD_LIMITS,
} from "./contract.ts";
import {
  byRecency,
  memoryText,
  placeLine,
  type Scope,
  type ScopedPlace,
  searchPlaces,
} from "./prompt.ts";

/**
 * One in the server's store, and a person's memory is this document in their own store, which
 * is why there is one definition.
 */
const NotesDoc = doc<MemoryDoc>("memory.notes", () => ({
  notes: "",
  places: [],
}));

/** How long a thread trusts what it read, so that a prompt is not a read of two documents. */
const FRESH_MS = 5_000;

type Problem = { code: FailureCode; message: string };
/** What a change says of itself. It cannot throw: it may be run more than once, on a copy. */
type Outcome = { problem: Problem } | { saved: MemoryDoc };

const problem = (code: FailureCode, message: string): Outcome => ({
  problem: { code, message },
});
// Copied out of the draft, which cannot be read once the change has settled.
const saved = (state: MemoryDoc): Outcome => ({
  saved: {
    notes: state.notes,
    places: state.places.map((place) => ({ ...place })),
  },
});

const lines = (text: string) =>
  text.split("\n").filter((line) => line.trim() !== "");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const sameName = (name: string) => {
  const wanted = name.trim().toLowerCase();
  return (place: Place) => place.name.toLowerCase() === wanted;
};

const full = (length: number) =>
  `That would make the notes ${length} characters; the limit is ${NOTES_LIMIT}. Shorten, merge or remove lines first.`;

function setNotes(state: MemoryDoc, text: string): Outcome {
  const next = text.replace(/\r\n?/g, "\n").trim();
  if (next.length > NOTES_LIMIT) return problem("conflict", full(next.length));
  state.notes = next;
  return saved(state);
}

function editNotes(
  state: MemoryDoc,
  edit: {
    action: "add" | "replace" | "remove";
    content?: string;
    match?: string;
  },
): Outcome {
  const content = edit.content === undefined ? "" : oneLine(edit.content);
  if (edit.action !== "remove" && content === "") {
    return problem("invalid", `"${edit.action}" needs content.`);
  }
  const match = edit.match ?? "";
  if (edit.action !== "add" && match === "") {
    return problem("invalid", `"${edit.action}" needs match.`);
  }
  const kept = lines(state.notes);
  if (edit.action === "add") {
    if (kept.includes(content)) return saved(state);
    kept.push(content);
  } else {
    const found = kept.flatMap((line, index) =>
      line.includes(match) ? [index] : [],
    );
    if (found.length === 0)
      return problem("not_found", `No line contains "${match}".`);
    if (found.length > 1) {
      return problem(
        "conflict",
        `${found.length} lines contain "${match}"; be more specific.`,
      );
    }
    if (edit.action === "replace") kept[found[0]!] = content;
    else kept.splice(found[0]!, 1);
  }
  const next = kept.join("\n");
  // Taking a line out is how room is made, so it is never what the cap refuses.
  if (edit.action !== "remove" && next.length > NOTES_LIMIT) {
    return problem("conflict", full(next.length));
  }
  state.notes = next;
  return saved(state);
}

const FIELDS = ["machine", "path", "clone", "base", "setup", "notes"] as const;

/** Save a place, which makes it the most recent: \`at\` is when, taken outside the change. */
function setPlace(state: MemoryDoc, input: Place, at: number): Outcome {
  // Every field is one line: the list in the prompt has a place on each line.
  const name = oneLine(input.name);
  if (name === "") return problem("invalid", "A place needs a name.");
  const index = state.places.findIndex(sameName(name));
  const place: KeptPlace = { ...state.places[index], name, touchedAt: at };
  for (const key of FIELDS) {
    const given = input[key];
    if (given === undefined) continue;
    const value = oneLine(given);
    // An empty field is how one is cleared.
    if (value === "") delete place[key];
    else place[key] = value;
  }
  // An id goes with the name it was found by, and a name given without one has none yet.
  if (input.machine !== undefined) {
    if (input.machineId !== undefined && place.machine !== undefined) {
      place.machineId = input.machineId;
    } else delete place.machineId;
  }
  if (place.path === undefined && place.clone === undefined) {
    return problem(
      "invalid",
      `A place has to say where it is: give "${name}" a path, or an address to clone from.`,
    );
  }
  if (index === -1) {
    state.places.push(place);
  } else {
    state.places[index] = place;
  }
  return saved(state);
}

/** Say a place was used to start work just now (\`at\`), so that it counts as recent. */
function usePlace(state: MemoryDoc, name: string, at: number): Outcome {
  const place = state.places.find(sameName(name));
  if (place === undefined)
    return problem("not_found", `There is no place called "${name}".`);
  place.touchedAt = at;
  return saved(state);
}

function removePlace(state: MemoryDoc, name: string): Outcome {
  const index = state.places.findIndex(sameName(name));
  if (index === -1)
    return problem("not_found", `There is no place called "${name}".`);
  state.places.splice(index, 1);
  return saved(state);
}

/** Said by a private thread's tools whenever the workspace's memory was what they were asked to write. */
export const NOT_SHARED =
  "This thread is private, so nothing is written from it to the workspace's memory, which everyone in the workspace reads.";
/**
 * Said when the agent of a thread someone other than the owner started is asked to change the
 * workspace's memory, as that person would be on its page.
 */
export const OWNER_ONLY =
  'Only the owner of this workspace changes the workspace\'s memory, and this thread was started by someone else. Nothing was changed. Save it to the memory of the person who started this thread instead, with scope "person", or tell them to ask the owner.';
/** Said after what was meant for the workspace's memory was saved for the thread's owner instead. */
export const MOVED = `${NOT_SHARED} It was saved to the memory of the person who started this thread instead, which only the threads they start read.`;

const text = (value: string) => ({
  output: [{ type: "text" as const, text: value }],
});
const refused = (value: string) => ({ ...text(value), isError: true });
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const ScopeParam = Type.Union(
  [Type.Literal("person"), Type.Literal("workspace")],
  {
    description:
      '"person": the memory of whoever started this thread, which goes with every thread they start; "workspace": shared by everyone in the workspace, and changed only in threads the workspace\'s owner started (anywhere else, write to "person"). Needed where there are two; leave it out where only one memory can be written (a private thread, a thread no person started).',
  },
);

/**
 * The scope a write means when none was given, where only one memory can be meant: a private
 * thread writes only the person's; a thread no person started has only the shared one. In a
 * thread everyone reads there are two, and guessing would put a note where it was not meant, so
 * it is asked.
 */
function implied(where: {
  private: boolean;
  person: string | null;
}): Scope | undefined {
  if (where.person === null) return "workspace";
  if (where.private) return "person";
  return undefined;
}

/**
 * Memory and places: what a thread knows before anyone says a word. A thread starts with a
 * model and a message and no project or machine picked, so this is how the agent knows where
 * work lives. There are two documents, one everyone shares and one for the person, each
 * holding prose notes and a list of places; the agent reads both as a prompt section and
 * writes them with two tools, and the app shows and edits them over HTTP. A private thread
 * reads both and writes only the person's (`target`).
 */
export const memoryPlugin = definePlugin({
  manifest: {
    id: "memory",
    name: "Memory",
    description:
      "What the agent remembers between threads, for a person and for everyone: notes, and the places where work lives.",
  },
  contracts: [memory],
  server(bb: ServerApi) {
    const store = bb.store;
    if (bb.realm === "store" && store !== null) {
      const notes = store.doc(NotesDoc);
      const scope: Scope = store.person === null ? "workspace" : "person";
      const view = (state: MemoryDoc): Memory => ({
        scope,
        notes: state.notes,
        places: state.places.map((place) => ({ ...place })),
        limits: { notes: NOTES_LIMIT },
      });
      // Everyone's memory is the owner's to change; a member changes her own. The agent acts as
      // whoever started its thread, so it writes everyone's memory only in the owner's threads.
      // A thread no person started (the host's own) is the server's, and writes it.
      const change = async (
        caller: Caller,
        edit: (state: MemoryDoc) => Outcome,
      ): Promise<Memory> => {
        if (scope === "workspace" && caller.role === "member") {
          if (caller.door !== "agent") {
            deny(
              "Only the owner changes everyone's memory. Your own memory is yours to change.",
            );
          }
          if (
            caller.user !== null &&
            (await bb.person(caller.user))?.role !== "owner"
          ) {
            deny(OWNER_ONLY);
          }
        }
        const outcome = await notes.update(edit);
        if ("problem" in outcome)
          return fail(outcome.problem.code, outcome.problem.message);
        bb.emit(memory.changed, { scope });
        return view(outcome.saved);
      };

      bb.implement(memory.read, async () => view(await notes.get()));
      bb.implement(memory.setNotes, (input, { caller }) =>
        change(caller, (state) => setNotes(state, input.notes)),
      );
      bb.implement(memory.editNotes, (input, { caller }) =>
        change(caller, (state) => editNotes(state, input)),
      );
      bb.implement(
        memory.setPlace,
        ({ scope: _scope, ...place }, { caller }) => {
          const at = bb.now();
          return change(caller, (state) => setPlace(state, place, at));
        },
      );
      bb.implement(memory.usePlace, async (input) => {
        const at = bb.now();
        const outcome = await notes.update((state) =>
          usePlace(state, input.name, at),
        );
        if ("problem" in outcome) return { used: false };
        bb.emit(memory.changed, { scope });
        return { used: true };
      });
      bb.implement(memory.removePlace, (input, { caller }) =>
        change(caller, (state) => removePlace(state, input.name)),
      );
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;

    // Who started a thread never changes, so it is asked once. It is asked of `info()`, which a
    // copy loaded before the thread was set up asks again.
    let asked: Promise<string | null> | undefined;
    const starter = async () => {
      asked ??= thread.info().then((info) => info.createdBy);
      return asked.catch((error) => {
        asked = undefined;
        throw error;
      });
    };

    // Sections are rendered before every model request: what was read is kept a few seconds.
    const read = new Map<Scope, { at: number; value: Memory }>();
    const keep = (value: Memory) => {
      read.set(value.scope, { at: bb.now(), value });
      return value;
    };
    const load = async (scope: Scope): Promise<Memory> => {
      const had = read.get(scope);
      if (had !== undefined && bb.now() - had.at < FRESH_MS) return had.value;
      try {
        return keep(await bb.call(memory.read, { scope }));
      } catch (error) {
        // A prompt is not worth failing a turn for: say what was known last, or nothing.
        bb.log.warn("Memory could not be read", {
          scope,
          reason: reason(error),
        });
        return (
          had?.value ?? {
            scope,
            notes: "",
            places: [],
            limits: { notes: NOTES_LIMIT },
          }
        );
      }
    };

    /**
     * The document a scope means in this thread, or why there is none to write.
     *
     * A private thread reads the shared memory and writes none of it: every thread reads that
     * memory, so a line written there would tell everyone what the thread was kept private for.
     * What it adds with scope "workspace" goes to the memory of the person who started it
     * instead, and the tool's answer says so (`moved`). What is already in the shared memory it
     * cannot change or remove (`adds: false`): turned towards the person's memory, a rewrite
     * would replace their notes with the shared ones. Whether a
     * thread is private is asked each time, since it can change; what was written while it was
     * private stays where it was put.
     */
    const target = async (
      given: Scope | undefined,
      adds: boolean,
      action: string,
    ): Promise<
      { scope: Scope; label: string; moved: string } | { error: string }
    > => {
      const person = await starter();
      const info = await thread.info();
      const scope = given ?? implied({ private: info.private, person });
      if (scope === undefined) {
        return {
          error: `"${action}" needs a scope here, where there are two memories: "person" for the memory of the person who started this thread, or "workspace" for the one everyone in the workspace shares.`,
        };
      }
      const shared = scope === "workspace";
      if (shared && !info.private) {
        // Asked each time: the owner's agent writes it, and nobody else's.
        if (person !== null && (await bb.person(person))?.role !== "owner") {
          return { error: OWNER_ONLY };
        }
        return { scope, label: "the workspace's memory", moved: "" };
      }
      // From here on it is a person's memory that would be written, asked for or not.
      const kept = shared ? `${NOT_SHARED} ` : "";
      if (shared && !adds) {
        return {
          error: `${kept}What is already there cannot be changed or removed from here. Use scope "person" for the memory of the person who started this thread, or leave it.`,
        };
      }
      if (person === null) {
        return {
          error: shared
            ? `${kept}No person started this thread, so there is no personal memory to save it to instead. Nothing was saved.`
            : 'No person started this thread, so there is no personal memory here. Use scope "workspace".',
        };
      }
      return {
        scope: "person",
        label: "the person's memory",
        moved: shared ? ` ${MOVED}` : "",
      };
    };

    const used = (value: Memory) =>
      `${value.notes.length}/${value.limits.notes} characters`;

    bb.agent.extend({
      sections: [
        section("memory", async () => {
          const person = await starter();
          const shared = await load("workspace");
          return memoryText({
            workspace: shared,
            person: person === null ? null : await load("person"),
            // Asked each time: a thread can be made private, or stop being it.
            private: (await thread.info()).private,
          });
        }),
      ],
      tools: [
        defineTool({
          name: "memory",
          description: `Edit the notes you keep between threads, shown to you in every thread: prose, one short line each (preferences, people, decisions), at most ${NOTES_LIMIT} characters per memory. "add" saves a line; "replace" and "remove" pick the one line containing "match"; "rewrite" replaces all the notes of the scope with "content", to merge lines when a memory is full. Where something lives is a place: use the places tool.`,
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("add"),
              Type.Literal("replace"),
              Type.Literal("remove"),
              Type.Literal("rewrite"),
            ]),
            scope: Type.Optional(ScopeParam),
            content: Type.Optional(
              Type.String({
                description:
                  "The line, for add and replace. All the notes, for rewrite.",
              }),
            ),
            match: Type.Optional(
              Type.String({
                description:
                  "Text that picks the line, for replace and remove.",
              }),
            ),
          }),
          replay: "safe",
          execute: async (args) => {
            const to = await target(
              args.scope,
              args.action === "add",
              args.action,
            );
            if ("error" in to) return refused(to.error);
            const { scope } = to;
            try {
              if (args.action === "rewrite") {
                if (args.content === undefined)
                  return refused('"rewrite" needs content.');
                const now = keep(
                  await bb.call(memory.setNotes, {
                    scope,
                    notes: args.content,
                  }),
                );
                return text(
                  `Saved. All of ${to.label} was replaced: ${used(now)}.`,
                );
              }
              const now = keep(
                await bb.call(memory.editNotes, {
                  scope,
                  action: args.action,
                  ...(args.content === undefined
                    ? {}
                    : { content: args.content }),
                  ...(args.match === undefined ? {} : { match: args.match }),
                }),
              );
              return text(`Saved to ${to.label}: ${used(now)}.${to.moved}`);
            } catch (error) {
              return refused(reason(error));
            }
          },
        }),
        defineTool({
          name: "places",
          description: `Remember where work lives: a named place on a machine and path, or an address to clone from, with its base branch, setup and one line of notes if you know them. "save" adds a place or changes the one of that name (given fields replace, "" clears one, the rest are kept); "remove" forgets one, leaving what is there alone; "search" finds places by words in their name, machine, path, clone or notes (your prompt shows only the most recent); "list" shows all, newest first. Save one when you first learn where something lives; correct it when it moves.`,
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("save"),
              Type.Literal("remove"),
              Type.Literal("search"),
              Type.Literal("list"),
            ]),
            scope: Type.Optional(ScopeParam),
            query: Type.Optional(
              Type.String({
                description: "Words to look for, for search.",
              }),
            ),
            name: Type.Optional(
              Type.String({
                description:
                  "What people call it, for example bb-150k. For save and remove.",
                maxLength: PLACE_FIELD_LIMITS.name,
              }),
            ),
            machine: Type.Optional(
              Type.String({
                description:
                  "The machine, by name. Naming someone's own computer here is what allows work on it.",
                maxLength: PLACE_FIELD_LIMITS.machine,
              }),
            ),
            path: Type.Optional(
              Type.String({
                description: "Where it is on that machine.",
                maxLength: PLACE_FIELD_LIMITS.path,
              }),
            ),
            clone: Type.Optional(
              Type.String({
                description:
                  "An address to clone it from, where it is not on a machine yet.",
                maxLength: PLACE_FIELD_LIMITS.clone,
              }),
            ),
            base: Type.Optional(
              Type.String({
                description: "The branch to start work from, for example main.",
                maxLength: PLACE_FIELD_LIMITS.base,
              }),
            ),
            setup: Type.Optional(
              Type.String({
                description:
                  "How to set up a fresh copy, for example pnpm install.",
                maxLength: PLACE_FIELD_LIMITS.setup,
              }),
            ),
            notes: Type.Optional(
              Type.String({
                description: "One line worth knowing before working there.",
                maxLength: PLACE_FIELD_LIMITS.notes,
              }),
            ),
          }),
          replay: "safe",
          execute: async (args) => {
            if (args.action === "list" || args.action === "search") {
              const person = await starter();
              // Asked for, so read now: another thread may have saved one a moment ago.
              read.clear();
              const shared = await load("workspace");
              const own = person === null ? null : await load("person");
              const known: ScopedPlace[] = [
                ...shared.places.map((one): ScopedPlace =>
                  own === null
                    ? { place: one }
                    : { place: one, scope: "workspace" },
                ),
                ...(own?.places ?? []).map((one): ScopedPlace => ({
                  place: one,
                  scope: "person",
                })),
              ];
              const lines = (found: ScopedPlace[]) =>
                found.map((one) => placeLine(one.place, one.scope)).join("\n");
              if (known.length === 0) return text("No places are saved yet.");
              if (args.action === "list") return text(lines(byRecency(known)));
              if (args.query === undefined || args.query.trim() === "") {
                return refused(
                  '"search" needs a query: words to find in a place.',
                );
              }
              const found = searchPlaces(known, args.query);
              return text(
                found.length === 0
                  ? `No place has any of those words, out of ${known.length}. Try other words, or "list" to see them all.`
                  : `${found.length} of ${known.length} places match:\n${lines(found)}`,
              );
            }
            if (args.name === undefined)
              return refused(`"${args.action}" needs a name.`);
            const to = await target(
              args.scope,
              args.action === "save",
              args.action,
            );
            if ("error" in to) return refused(to.error);
            const { scope } = to;
            try {
              if (args.action === "remove") {
                const now = keep(
                  await bb.call(memory.removePlace, { scope, name: args.name }),
                );
                return text(
                  `Removed "${args.name}" from ${to.label}, which now holds ${now.places.length} ${now.places.length === 1 ? "place" : "places"}.`,
                );
              }
              const {
                action: _action,
                scope: _scope,
                query: _query,
                name,
                ...fields
              } = args;
              // The machine is saved by its id beside its name, as everything saved about a
              // computer is; one this thread cannot use is saved by its name alone.
              const machine =
                fields.machine === undefined || fields.machine.trim() === ""
                  ? {}
                  : await bb
                      .call(machines.find, {
                        threadId: thread.id,
                        computer: fields.machine,
                      })
                      .then(
                        (found) => ({
                          machine: found.name,
                          machineId: found.id,
                        }),
                        () => ({}),
                      );
              const now = keep(
                await bb.call(memory.setPlace, {
                  scope,
                  name,
                  ...fields,
                  ...machine,
                }),
              );
              const place = now.places.find(sameName(name!));
              return text(
                `Saved to ${to.label} (${now.places.length} ${now.places.length === 1 ? "place" : "places"}):\n${
                  place === undefined ? name : placeLine(place)
                }${to.moved === "" ? "" : `\n${to.moved.trim()}`}`,
              );
            } catch (error) {
              return refused(reason(error));
            }
          },
        }),
      ],
    });
  },
});
