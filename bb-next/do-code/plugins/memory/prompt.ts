import { type KeptPlace, NOTES_LIMIT, type Place, PLACES_SHOWN } from "./contract.ts"

export type MemoryView = { notes: string; places: readonly KeptPlace[] }
export type Scope = "person" | "workspace" | "channel"

/** The place a thread is a session on (or under one on), and its notes. */
export type PlaceView = {
  /** How it is named: `#storefront`, or `this direct message`. */
  words: string
  /** Only its people read it: a private channel or a direct message. */
  private: boolean
  notes: string
}

export interface MemoryTextInput {
  /** The memory of the workspace the thread lives in. */
  workspace: MemoryView
  /**
   * The memory of whoever started the thread. Null for a thread no person started. Not read
   * when `personal` is set, where it is the same document as `workspace`.
   */
  person?: MemoryView | null
  /** The thread lives in a personal workspace: there is one memory and it is the person's. */
  personal: boolean
  /**
   * The thread is private. It reads the workspace's memory like any other, and writes none of
   * it: see `PRIVATE`. It changes nothing where there is one memory.
   */
  private?: boolean
  /**
   * The place the thread is a session on. Its notes are read beside the workspace's, and the
   * person's memory is neither shown nor written: everyone in the place reads what is said.
   */
  place?: PlaceView | null
}

const WHAT = `What to remember:
- Save something as soon as you learn it, if it will still be true in another thread: how the person or the team likes things done ("branch from main", "use pnpm"), who they are, a decision that holds. One short line each.
- Do not save what only matters to this thread, what the code or the machine tells you anyway, or secrets (keys, tokens, passwords).
- When the notes of a memory are full, merge or remove lines to make room.`

const PLACES = `Places:
- A place is where a piece of work lives: a name, a machine, a path or an address to clone from, the branch to start from, how to set it up. Nobody configures one. You write it down with the \`places\` tool the first time you learn where something lives, and correct it when it turns out to be wrong.
- When the person names a place, or the task clearly belongs to one, work there without asking: on its machine, from its base branch, with its setup.
- There is no limit on places: save each new one, and remove one only when it is wrong or gone. Only the most recently saved or used are listed below; the \`places\` tool's "search" finds the rest.
- When you do not know where something lives, do not guess. Search your places first; a quick look on a machine is fine, but do not go searching the rest of a machine for it. Then ask the person, offer the places and machines you know as choices, and save the answer as a place before you start.
- Never work on a machine that has someone's own things on it, such as a person's computer, unless one of your places or the person in this thread names it. A place that names such a machine is what allows it.`

const INTRO = `You remember things between threads. A thread starts with nothing but its transcript: the notes and places below are what carries over. They are shown to you in every thread, and people can read and edit them. Change the notes with the \`memory\` tool and the places with the \`places\` tool.`

const ONE = `This thread is in a personal workspace, so there is one memory, the person's. The scopes "person" and "workspace" both mean it.`

const TWO = `There are two memories. "workspace" is shared by everyone in this workspace: when a note there is about one person, say who. "person" belongs to whoever started this thread, goes with every thread they start, and is theirs alone: it is not about anyone else who writes here, and only they can have it changed.`

const NO_PERSON = `No person started this thread, so there is only the workspace's memory, which everyone in the workspace shares.`

/**
 * What a private thread is told. The workspace's memory is read by every thread in the
 * workspace, so what a private thread learns must not be written there.
 */
export const PRIVATE = `This thread is private. You still read the workspace's memory, but nothing is written to it from here, because everyone in the workspace reads it. A note or a place you save with scope "workspace" is saved to the memory of the person who started this thread instead, and the tool says so. What is already in the workspace's memory cannot be changed or removed from a private thread.`

/** What a session on a place is told: the place's notes, the workspace's, and nobody's own. */
export function placeIntro(place: PlaceView): string {
  const nobody =
    "The memory of the person who started this session is not shown here, and nothing is written to it from here."
  if (place.private) {
    return `This thread is a session on ${place.words}, which only its people read. Its own notes ("channel") are the one memory you write from here. You read the workspace's memory, which everyone in the team reads, but nothing is written to it from here: what is said in a private place stays there. ${nobody}`
  }
  return `This thread is a session on ${place.words}, and everyone there reads what you write. There are two memories here. "channel" is ${place.words}'s own notes, which every session there is shown: what holds for the work done there. "workspace" is shared by everyone in the team, in every thread: only what holds everywhere, and when a note there is about one person, say who. ${nobody}`
}

const capital = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`

const EMPTY = "(Nothing saved yet.)"

/** One place on one line: its name, where it is, and what to know before working there. */
export function placeLine(place: Place, scope?: Scope): string {
  const where =
    place.path === undefined
      ? place.machine === undefined
        ? []
        : [`on ${place.machine}`]
      : [`${place.path}${place.machine === undefined ? "" : ` on ${place.machine}`}`]
  const parts = [
    ...where,
    ...(place.clone === undefined ? [] : [`clone from ${place.clone}`]),
    ...(place.base === undefined ? [] : [`base ${place.base}`]),
    ...(place.setup === undefined ? [] : [`setup: ${place.setup}`]),
    ...(place.notes === undefined ? [] : [`note: ${place.notes}`]),
  ]
  return `- ${place.name}${scope === undefined ? "" : ` [${scope}]`}: ${parts.join("; ")}`
}

/** A place with the memory it is kept in, where there are two to say it of. */
export type ScopedPlace = { place: KeptPlace; scope?: Scope }

/**
 * Places from newest to oldest: by when they were last saved, changed or used, and those with
 * no such time (saved before there was one) after all that have one, the later in their list
 * first.
 */
export function byRecency(places: readonly ScopedPlace[]): ScopedPlace[] {
  return places
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const at = (b.entry.place.touchedAt ?? 0) - (a.entry.place.touchedAt ?? 0)
      return at !== 0 ? at : b.index - a.index
    })
    .map(({ entry }) => entry)
}

/**
 * The places a prompt shows: the \`limit\` most recent of all it reads, in the order they are
 * kept. Kept order and not newest first, so that using a place that is already shown leaves the
 * prompt as it was, and the provider's cache with it; only a place coming into view changes it.
 */
export function shownPlaces(
  places: readonly ScopedPlace[],
  limit = PLACES_SHOWN,
): { shown: ScopedPlace[]; hidden: number } {
  if (places.length <= limit) return { shown: [...places], hidden: 0 }
  const recent = new Set(byRecency(places).slice(0, limit))
  return { shown: places.filter((entry) => recent.has(entry)), hidden: places.length - limit }
}

/** What a search looks in: where a place is and what it is called and said to be. */
const searched = (place: Place) =>
  [place.name, place.machine, place.path, place.clone, place.notes]
    .filter((part) => part !== undefined)
    .join("\n")
    .toLowerCase()

/** The words of a search: split on spaces and quotes, whatever the case. */
export const searchWords = (query: string): string[] => [
  ...new Set(
    query
      .toLowerCase()
      .split(/[\s"'`]+/)
      .filter((word) => word !== ""),
  ),
]

/**
 * The places with any of the words in their name, machine, path, clone address or notes: those
 * with the most of them first, and the newest first among those with as many.
 */
export function searchPlaces(places: readonly ScopedPlace[], query: string): ScopedPlace[] {
  const words = searchWords(query)
  if (words.length === 0) return []
  return byRecency(places)
    .map((entry) => {
      const text = searched(entry.place)
      return { entry, found: words.filter((word) => text.includes(word)).length }
    })
    .filter(({ found }) => found > 0)
    .sort((a, b) => b.found - a.found)
    .map(({ entry }) => entry)
}

const NONE = `Places you know: none yet. Ask where the work lives, and remember the answer.`

/** The list of places in a prompt, and how many more there are that it leaves out. */
function placesBlock(places: readonly ScopedPlace[]): string {
  if (places.length === 0) return NONE
  const { shown, hidden } = shownPlaces(places)
  const lines = shown.map(({ place, scope }) => placeLine(place, scope)).join("\n")
  if (hidden === 0) return `Places you know:\n${lines}`
  return `Places you know (the ${shown.length} saved or used most lately; ${hidden} older ${hidden === 1 ? "one is" : "ones are"} not shown: find them with the \`places\` tool's "search" action, or "list" for all):\n${lines}`
}

const notes = (title: string, memory: MemoryView) =>
  `${title} (${memory.notes.length}/${NOTES_LIMIT} characters):\n${memory.notes === "" ? EMPTY : memory.notes}`

/**
 * The prompt section. It is built from the documents and nothing else, so its text is the same
 * from one request to the next until a document changes, which is what lets the provider's
 * cache hold.
 */
export function memoryText(input: MemoryTextInput): string {
  const place = input.place ?? null
  if (place !== null) {
    return [
      INTRO,
      placeIntro(place),
      WHAT,
      PLACES,
      notes(`${capital(place.words)}'s notes`, { notes: place.notes, places: [] }),
      notes("The workspace's notes", input.workspace),
      placesBlock(input.workspace.places.map((one) => ({ place: one }))),
    ].join("\n\n")
  }
  const person = input.personal ? null : (input.person ?? null)
  const blocks = [
    INTRO,
    input.personal ? ONE : person === null ? NO_PERSON : TWO,
    ...(input.private === true && !input.personal ? [PRIVATE] : []),
    WHAT,
    PLACES,
  ]
  if (input.personal) {
    blocks.push(notes("Notes", input.workspace))
  } else {
    blocks.push(notes("The workspace's notes", input.workspace))
    if (person !== null) blocks.push(notes("Notes of the person who started this thread", person))
  }
  // Where a place is kept is only worth saying when there are two memories to keep it in.
  blocks.push(
    placesBlock([
      ...input.workspace.places.map((place): ScopedPlace =>
        person === null ? { place } : { place, scope: "workspace" },
      ),
      ...(person === null
        ? []
        : person.places.map((place) => ({ place, scope: "person" as const }))),
    ]),
  )
  return blocks.join("\n\n")
}
