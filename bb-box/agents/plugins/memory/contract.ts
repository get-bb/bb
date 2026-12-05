import { contract, event, op, type Static, Type } from "@bb-box/agents-plugin";

/**
 * The notes are put into every prompt of every thread, so they have a hard cap, and a write over
 * it is refused instead of cut: whoever writes has to make room.
 */
export const NOTES_LIMIT = 2200;
/**
 * Places have no cap. A prompt shows only this many of them, the ones saved or used most lately
 * across the memories it reads (`shownPlaces` in prompt.ts); the rest are found with the
 * `places` tool's search.
 */
export const PLACES_SHOWN = 20;
export const PLACE_FIELD_LIMITS = {
  name: 60,
  machine: 60,
  path: 300,
  clone: 300,
  base: 120,
  setup: 300,
  notes: 300,
} as const;

const field = (name: keyof typeof PLACE_FIELD_LIMITS, description: string) =>
  Type.String({ maxLength: PLACE_FIELD_LIMITS[name], description });

/**
 * A place: what a project was, learned instead of configured. It is told apart from another by
 * its name, whatever the case, and has to say where it is: a path, or an address to clone from.
 */
export const PlaceShape = Type.Object({
  name: Type.String({
    minLength: 1,
    maxLength: PLACE_FIELD_LIMITS.name,
    description: "What people call it, for example bb-150k",
  }),
  machine: Type.Optional(field("machine", "The machine it is on, by name")),
  /**
   * That machine's id, which the place is matched by, so a rename does not lose it: set where
   * the place is saved from a thread that may use the machine (`machines.find`), and kept only
   * with the name it was found by. The name stays, for the agent's words.
   */
  machineId: Type.Optional(Type.String({ maxLength: 200 })),
  path: Type.Optional(field("path", "Where it is on that machine")),
  clone: Type.Optional(field("clone", "An address to clone it from")),
  base: Type.Optional(field("base", "The branch to start work from")),
  setup: Type.Optional(
    field("setup", "How to set up a fresh copy, for example pnpm install"),
  ),
  notes: Type.Optional(
    field("notes", "One line worth knowing before working there"),
  ),
});
export type Place = Static<typeof PlaceShape>;

/**
 * A place as it is kept: with when it was last saved, changed or used to start work (a worktree
 * made at it), which is what decides whether a prompt shows it. Set by the memory plugin and never
 * by whoever saves the place. A place saved before there was such a time has none, and counts as
 * older than any that has one.
 */
export const KeptPlaceShape = Type.Object({
  ...PlaceShape.properties,
  touchedAt: Type.Optional(
    Type.Number({
      description:
        "When it was last saved, changed or used to start work, in ms since the epoch",
    }),
  ),
});
export type KeptPlace = Static<typeof KeptPlaceShape>;

/** The document: one in the server's store, and one in each person's own. */
export type MemoryDoc = { notes: string; places: KeptPlace[] };

const Limits = Type.Object({ notes: Type.Number() });

/**
 * Whose memory: `person` is the caller's own (from a thread, its starter's), `workspace` (the
 * default) the one everyone shares.
 */
const Scope = Type.Union([Type.Literal("person"), Type.Literal("workspace")]);
const InScope = { scope: Type.Optional(Scope) };
const own = (input: { scope?: string }) => input.scope === "person";

/** What every operation answers with: the document as it now is, and how much it may hold. */
export const MemoryShape = Type.Object({
  scope: Scope,
  notes: Type.String(),
  places: Type.Array(KeptPlaceShape),
  limits: Limits,
});
export type Memory = Static<typeof MemoryShape>;

export const memory = contract("memory", {
  read: op({
    scope: "store",
    audit: false,
    input: Type.Object(InScope),
    own,
    output: MemoryShape,
    description:
      "What is remembered, for everyone or for the caller: its notes and the places it knows",
    doors: { http: { method: "GET", path: "/memory" } },
  }),
  setNotes: op({
    scope: "store",
    kind: "write",
    // Longer text is refused by the implementation, which can say how long it was.
    input: Type.Object({ ...InScope, notes: Type.String() }),
    own,
    output: MemoryShape,
    description: "Replace a memory's notes with new text",
    doors: { http: { method: "PUT", path: "/memory/notes" } },
  }),
  /**
   * Change one line of the notes where they are kept, so that two threads writing at once do
   * not overwrite each other, which replacing the whole text from a copy would.
   */
  editNotes: op({
    scope: "store",
    kind: "write",
    input: Type.Object({
      ...InScope,
      action: Type.Union([
        Type.Literal("add"),
        Type.Literal("replace"),
        Type.Literal("remove"),
      ]),
      /** The line, for add and replace. */
      content: Type.Optional(Type.String()),
      /** Text found in exactly one line, which says which line to replace or remove. */
      match: Type.Optional(Type.String()),
    }),
    own,
    output: MemoryShape,
    description: "Add, replace or remove one line of a memory's notes",
    doors: { http: { method: "POST", path: "/memory/notes/edit" } },
  }),
  /**
   * Add a place, or change the one of the same name. Of a place that is there, the fields
   * given replace what it had, an empty string clears one, and the rest are left alone.
   */
  setPlace: op({
    scope: "store",
    kind: "write",
    input: Type.Object({ ...InScope, ...PlaceShape.properties }),
    own,
    output: MemoryShape,
    description:
      "Remember where something lives, or change what is remembered about it",
    doors: { http: { method: "PUT", path: "/memory/places" } },
  }),
  removePlace: op({
    scope: "store",
    kind: "write",
    input: Type.Object({ ...InScope, name: Type.String({ minLength: 1 }) }),
    own,
    output: MemoryShape,
    description: "Forget a place. What is at the place is left alone.",
    doors: { http: { method: "DELETE", path: "/memory/places/:name" } },
  }),
  /**
   * Say a place was used to start work, so that it counts as recent (`KeptPlace.touchedAt`).
   * Called by the git plugin when a worktree is made at a place; a name that is not there is no
   * failure, only nothing to do.
   */
  usePlace: op({
    scope: "store",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ ...InScope, name: Type.String({ minLength: 1 }) }),
    own,
    output: Type.Object({ used: Type.Boolean() }),
    description: "Mark a place as just used to start work",
  }),
  /** A memory's notes or places changed, so whatever shows them can read them again. */
  changed: event(Type.Object({ scope: Scope })),
});
