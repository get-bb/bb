import {
  type Caller,
  channels,
  definePlugin,
  doc,
  fail,
  type FailureCode,
  OpError,
  type ServerApi,
  type ThreadAudience,
} from "@do-code/plugin"
import { defineTool, section, Type } from "@do-code/plugin/agent"
import { personalWorkspaceId } from "@do-code/protocol"
import {
  type KeptPlace,
  type Memory,
  memory,
  type MemoryDoc,
  NOTES_LIMIT,
  type Place,
  PLACE_FIELD_LIMITS,
  type PlaceNotes,
  type PlaceNotesDoc,
} from "./contract.ts"
import {
  byRecency,
  memoryText,
  placeLine,
  type Scope,
  type ScopedPlace,
  searchPlaces,
} from "./prompt.ts"

/**
 * One per workspace. A person's memory is this document in their personal workspace, which is
 * why there is one definition and no second store.
 */
const NotesDoc = doc<MemoryDoc>("memory.notes", () => ({ notes: "", places: [] }))
/** One per team: the notes of each of its places, by the place's id. */
const PlaceNotesDoc = doc<PlaceNotesDoc>("memory.placeNotes", () => ({ notes: {} }))

/** Whom a call from a thread's agent reads for (`channels.audience`); null for any other. */
async function readsFor(bb: ServerApi, caller: Caller): Promise<ThreadAudience | null> {
  if (caller.door !== "agent" || caller.thread === null || caller.role === "system") return null
  return bb.call(channels.audience, { threadId: caller.thread })
}

/** How long a thread trusts what it read, so that a prompt is not a read of two documents. */
const FRESH_MS = 5_000

type Problem = { code: FailureCode; message: string }
/** What a change says of itself. It cannot throw: it may be run more than once, on a copy. */
type Outcome = { problem: Problem } | { saved: MemoryDoc }

const problem = (code: FailureCode, message: string): Outcome => ({ problem: { code, message } })
// Copied out of the draft, which cannot be read once the change has settled.
const saved = (state: MemoryDoc): Outcome => ({
  saved: { notes: state.notes, places: state.places.map((place) => ({ ...place })) },
})

const lines = (text: string) => text.split("\n").filter((line) => line.trim() !== "")
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
const sameName = (name: string) => {
  const wanted = name.trim().toLowerCase()
  return (place: Place) => place.name.toLowerCase() === wanted
}

const full = (length: number) =>
  `That would make the notes ${length} characters; the limit is ${NOTES_LIMIT}. Shorten, merge or remove lines first.`

function setNotes(state: MemoryDoc, text: string): Outcome {
  const next = text.replace(/\r\n?/g, "\n").trim()
  if (next.length > NOTES_LIMIT) return problem("conflict", full(next.length))
  state.notes = next
  return saved(state)
}

function editNotes(
  state: MemoryDoc,
  edit: { action: "add" | "replace" | "remove"; content?: string; match?: string },
): Outcome {
  const content = edit.content === undefined ? "" : oneLine(edit.content)
  if (edit.action !== "remove" && content === "") {
    return problem("invalid", `"${edit.action}" needs content.`)
  }
  const match = edit.match ?? ""
  if (edit.action !== "add" && match === "") {
    return problem("invalid", `"${edit.action}" needs match.`)
  }
  const kept = lines(state.notes)
  if (edit.action === "add") {
    if (kept.includes(content)) return saved(state)
    kept.push(content)
  } else {
    const found = kept.flatMap((line, index) => (line.includes(match) ? [index] : []))
    if (found.length === 0) return problem("not_found", `No line contains "${match}".`)
    if (found.length > 1) {
      return problem("conflict", `${found.length} lines contain "${match}"; be more specific.`)
    }
    if (edit.action === "replace") kept[found[0]!] = content
    else kept.splice(found[0]!, 1)
  }
  const next = kept.join("\n")
  // Taking a line out is how room is made, so it is never what the cap refuses.
  if (edit.action !== "remove" && next.length > NOTES_LIMIT) {
    return problem("conflict", full(next.length))
  }
  state.notes = next
  return saved(state)
}

const FIELDS = ["machine", "path", "clone", "base", "setup", "notes"] as const

/** Save a place, which makes it the most recent: \`at\` is when, taken outside the change. */
function setPlace(state: MemoryDoc, input: Place, at: number): Outcome {
  // Every field is one line: the list in the prompt has a place on each line.
  const name = oneLine(input.name)
  if (name === "") return problem("invalid", "A place needs a name.")
  const index = state.places.findIndex(sameName(name))
  const place: KeptPlace = { ...state.places[index], name, touchedAt: at }
  for (const key of FIELDS) {
    const given = input[key]
    if (given === undefined) continue
    const value = oneLine(given)
    // An empty field is how one is cleared.
    if (value === "") delete place[key]
    else place[key] = value
  }
  if (place.path === undefined && place.clone === undefined) {
    return problem(
      "invalid",
      `A place has to say where it is: give "${name}" a path, or an address to clone from.`,
    )
  }
  if (index === -1) {
    state.places.push(place)
  } else {
    state.places[index] = place
  }
  return saved(state)
}

/** Say a place was used to start work just now (\`at\`), so that it counts as recent. */
function usePlace(state: MemoryDoc, name: string, at: number): Outcome {
  const place = state.places.find(sameName(name))
  if (place === undefined) return problem("not_found", `There is no place called "${name}".`)
  place.touchedAt = at
  return saved(state)
}

function removePlace(state: MemoryDoc, name: string): Outcome {
  const index = state.places.findIndex(sameName(name))
  if (index === -1) return problem("not_found", `There is no place called "${name}".`)
  state.places.splice(index, 1)
  return saved(state)
}

/** A place's notes, or none. */
const noteOf = (state: Readonly<PlaceNotesDoc>, channelId: string): string =>
  Object.hasOwn(state.notes, channelId) ? (state.notes[channelId] ?? "") : ""

/** Said by a private thread's tools whenever the workspace's memory was what they were asked to write. */
export const NOT_SHARED =
  "This thread is private, so nothing is written from it to the workspace's memory, which everyone in the workspace reads."
/** Said after what was meant for the workspace's memory was saved for the thread's owner instead. */
export const MOVED = `${NOT_SHARED} It was saved to the memory of the person who started this thread instead, which only the threads they start read.`

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] })
const refused = (value: string) => ({ ...text(value), isError: true })
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

const ScopeParam = Type.Union(
  [Type.Literal("person"), Type.Literal("workspace"), Type.Literal("channel")],
  {
    description:
      '"person": the memory of whoever started this thread, which goes with every thread they start; "workspace": shared by everyone in the workspace; "channel": in a session on a channel, its notes. Needed in a team workspace; leave it out where only one memory can be written (a personal workspace, a private thread, a thread no person started).',
  },
)

/** Said where a session on a place is asked for the memory of the person who started it. */
export const NOT_PERSON =
  "This thread is a session on a channel, which everyone there reads, so it is not told, and writes nothing to, the memory of the person who started it."

/** How a place is named in what the agent is told. */
const wordsOf = (place: { kind: string; name: string }) =>
  place.kind === "direct" ? "this direct message" : `#${place.name}`

/**
 * The scope a write means when none was given, where only one memory can be meant: in a
 * personal workspace both scopes are the person's memory; a private thread writes only the
 * person's; a thread no person started has only the workspace's. In a team thread everyone
 * reads there are two, and guessing would put a note where it was not meant, so it is asked.
 */
function implied(where: {
  personal: boolean
  private: boolean
  person: string | null
}): Scope | undefined {
  if (where.personal) return "person"
  if (where.person === null) return "workspace"
  if (where.private) return "person"
  return undefined
}

/**
 * Memory and places: what a thread knows before anyone says a word. A thread starts with a
 * model and a message and no project or machine picked, so this is how the agent knows where
 * work lives. There are two documents, one for the workspace and one for the person, each
 * holding prose notes and a list of places; the agent reads both as a prompt section and
 * writes them with two tools, and the app shows and edits them over HTTP. A private thread
 * reads both and writes only the person's (`target`).
 */
export const memoryPlugin = definePlugin({
  manifest: {
    id: "memory",
    name: "Memory",
    description:
      "What the agent remembers between threads, for a person and for a workspace: notes, and the places where work lives.",
    enabledByDefault: true,
    permissions: { agent: ["tools", "sections"] },
  },
  contracts: [memory],
  server(bb: ServerApi) {
    const workspace = bb.workspace
    if (bb.realm === "workspace" && workspace !== null) {
      const notes = workspace.doc(NotesDoc)
      const view = (state: MemoryDoc): Memory => ({
        workspaceId: workspace.id,
        notes: state.notes,
        places: state.places.map((place) => ({ ...place })),
        limits: { notes: NOTES_LIMIT },
      })
      const change = async (edit: (state: MemoryDoc) => Outcome): Promise<Memory> => {
        const outcome = await notes.update(edit)
        if ("problem" in outcome) return fail(outcome.problem.code, outcome.problem.message)
        bb.emit(memory.changed, { workspaceId: workspace.id })
        return view(outcome.saved)
      }

      /**
       * A session on a place is not told, and writes nothing to, a person's memory: everyone in
       * the place reads what it says. From a private place it writes nothing to the workspace's
       * either, which the whole team reads. Its tools say so first; this holds for anything
       * else its agent calls.
       */
      const personal = workspace.id.startsWith("personal:")
      const heldBack = async (caller: Caller, writes: boolean): Promise<void> => {
        const place = (await readsFor(bb, caller))?.place ?? null
        if (place === null) return
        if (personal) {
          throw new OpError(
            "forbidden",
            "A session on a channel is not told, and writes nothing to, the memory of the person who started it.",
          )
        }
        if (writes && place.private) {
          throw new OpError(
            "forbidden",
            "Nothing is written to the workspace's memory from a private channel or a direct message.",
          )
        }
      }

      bb.implement(memory.read, async (_input, { caller }) => {
        await heldBack(caller, false)
        return view(await notes.get())
      })
      bb.implement(memory.setNotes, async (input, { caller }) => {
        await heldBack(caller, true)
        return change((state) => setNotes(state, input.notes))
      })
      bb.implement(memory.editNotes, async (input, { caller }) => {
        await heldBack(caller, true)
        return change((state) => editNotes(state, input))
      })
      bb.implement(memory.setPlace, async ({ workspaceId: _workspaceId, ...place }, { caller }) => {
        await heldBack(caller, true)
        const at = bb.now()
        return change((state) => setPlace(state, place, at))
      })
      bb.implement(memory.usePlace, async (input, { caller }) => {
        await heldBack(caller, true)
        const at = bb.now()
        const outcome = await notes.update((state) => usePlace(state, input.name, at))
        if ("problem" in outcome) return { used: false }
        bb.emit(memory.changed, { workspaceId: workspace.id })
        return { used: true }
      })
      bb.implement(memory.removePlace, async (input, { caller }) => {
        await heldBack(caller, true)
        return change((state) => removePlace(state, input.name))
      })

      // A place's notes. Whoever may read the place reads and writes them (`channels.get`
      // decides, for a thread's agent by everyone who reads its thread); an agent writes only
      // those of the place its session is on.
      const placeNotes = workspace.doc(PlaceNotesDoc)
      const placeView = (channelId: string, text: string): PlaceNotes => ({
        workspaceId: workspace.id,
        channelId,
        notes: text,
        limit: NOTES_LIMIT,
      })
      const reachPlace = (channelId: string) =>
        bb.call(channels.get, { workspaceId: workspace.id, channelId })
      const changePlace = async (
        channelId: string,
        caller: Caller,
        edit: (state: MemoryDoc) => Outcome,
      ): Promise<PlaceNotes> => {
        await reachPlace(channelId)
        const audience = await readsFor(bb, caller)
        if (audience !== null && audience.place?.channelId !== channelId) {
          throw new OpError("forbidden", "A session writes only the notes of the place it is on.")
        }
        const outcome = await placeNotes.update((state) => {
          const draft: MemoryDoc = { notes: noteOf(state, channelId), places: [] }
          const result = edit(draft)
          if ("saved" in result) state.notes[channelId] = result.saved.notes
          return result
        })
        if ("problem" in outcome) return fail(outcome.problem.code, outcome.problem.message)
        bb.emit(memory.changed, { workspaceId: workspace.id, channelId })
        return placeView(channelId, outcome.saved.notes)
      }
      bb.implement(memory.placeNotes, async ({ channelId }) => {
        await reachPlace(channelId)
        return placeView(channelId, noteOf(await placeNotes.get(), channelId))
      })
      bb.implement(memory.setPlaceNotes, ({ channelId, notes: text }, { caller }) =>
        changePlace(channelId, caller, (state) => setNotes(state, text)),
      )
      bb.implement(memory.editPlaceNotes, ({ channelId, ...edit }, { caller }) =>
        changePlace(channelId, caller, (state) => editNotes(state, edit)),
      )
    }

    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return

    // Where a thread lives and who started it never change, so they are asked once. They are
    // asked of `info()` and not read from `thread.workspaceId`, which is still empty in the
    // copy that was loaded before the thread was set up.
    let asked: Promise<{ home: string; createdBy: string | null }> | undefined
    const where = async () => {
      asked ??= thread
        .info()
        .then((info) => ({ home: info.workspaceId, createdBy: info.createdBy }))
      const { home, createdBy } = await asked.catch((error) => {
        asked = undefined
        throw error
      })
      const person = createdBy === null ? null : personalWorkspaceId(createdBy)
      return { home, createdBy, person, personal: person === home }
    }

    // The place this thread is a session on, or under one on (`channels.audience`): its notes
    // stand in for the person's. Kept a few seconds, as what was read is: its name may change.
    let placed:
      { at: number; value: Promise<NonNullable<ThreadAudience["place"]> | null> } | undefined
    const placeOf = () => {
      if (placed === undefined || bb.now() - placed.at >= FRESH_MS) {
        const value = bb
          .call(channels.audience, { threadId: thread.id })
          .then((audience) => audience?.place ?? null)
        placed = { at: bb.now(), value }
        value.catch(() => {
          placed = undefined
        })
      }
      return placed.value
    }
    const placeRead = new Map<string, { at: number; value: string }>()
    const loadPlace = async (workspaceId: string, channelId: string): Promise<string> => {
      const had = placeRead.get(channelId)
      if (had !== undefined && bb.now() - had.at < FRESH_MS) return had.value
      try {
        const value = (await bb.call(memory.placeNotes, { workspaceId, channelId })).notes
        placeRead.set(channelId, { at: bb.now(), value })
        return value
      } catch (error) {
        bb.log.warn("A channel's notes could not be read", { channelId, reason: reason(error) })
        return had?.value ?? ""
      }
    }
    const keepPlace = (value: PlaceNotes) => {
      placeRead.set(value.channelId, { at: bb.now(), value: value.notes })
      return value
    }

    // Sections are rendered before every model request: what was read is kept a few seconds.
    const read = new Map<string, { at: number; value: Memory }>()
    const keep = (value: Memory) => {
      read.set(value.workspaceId, { at: bb.now(), value })
      return value
    }
    const load = async (workspaceId: string): Promise<Memory> => {
      const had = read.get(workspaceId)
      if (had !== undefined && bb.now() - had.at < FRESH_MS) return had.value
      try {
        const value = await bb.call(memory.read, { workspaceId })
        return keep({ ...value, workspaceId })
      } catch (error) {
        // A prompt is not worth failing a turn for: say what was known last, or nothing.
        bb.log.warn("Memory could not be read", { workspaceId, reason: reason(error) })
        return (
          had?.value ?? {
            workspaceId,
            notes: "",
            places: [],
            limits: { notes: NOTES_LIMIT },
          }
        )
      }
    }

    /**
     * The document a scope means in this thread, or why there is none to write.
     *
     * A private thread reads the workspace's memory and writes none of it: every thread in the
     * workspace reads that memory, so a line written there would tell everyone what the thread
     * was kept private for. What it adds with scope "workspace" goes to the memory of the
     * person who started it instead, and the tool's answer says so (`moved`). What is already
     * in the workspace's memory it cannot change or remove (`adds: false`): turned towards the
     * person's memory, a rewrite would replace their notes with the workspace's. Whether a
     * thread is private is asked each time, since it can change; what was written while it was
     * private stays where it was put.
     */
    const target = async (
      given: Scope | undefined,
      adds: boolean,
      action: string,
    ): Promise<
      { workspaceId: string; label: string; moved: string; channelId?: string } | { error: string }
    > => {
      const { home, createdBy, person, personal } = await where()
      // A session on a place writes the place's notes, or (from a public channel) the
      // workspace's; never a person's, which everyone in the place would then read about.
      const place = await placeOf()
      if (place !== null) {
        const words = wordsOf(place)
        const scope = given ?? "channel"
        if (scope === "person") return { error: NOT_PERSON }
        if (scope === "channel") {
          return {
            workspaceId: home,
            channelId: place.channelId,
            label: `${words}'s notes`,
            moved: "",
          }
        }
        if (place.private) {
          return {
            error: `This thread is a session on ${words}, which only its people read, so nothing is written from it to the workspace's memory, which everyone in the team reads. Use scope "channel".`,
          }
        }
        return { workspaceId: home, label: "the workspace's memory", moved: "" }
      }
      if (given === "channel") {
        return {
          error:
            'This thread is not a session on a channel, so there are no channel notes here. Use scope "workspace" or "person".',
        }
      }
      const info = await thread.info()
      const scope = given ?? implied({ personal, private: info.private, person })
      if (scope === undefined) {
        return {
          error: `"${action}" needs a scope in this workspace, which has two memories: "person" for the memory of the person who started this thread, or "workspace" for the one everyone in the workspace shares.`,
        }
      }
      const shared = scope === "workspace" && !personal
      if (shared && !info.private) {
        return { workspaceId: home, label: "the workspace's memory", moved: "" }
      }
      // From here on it is a person's memory that would be written, asked for or not.
      const kept = shared ? `${NOT_SHARED} ` : ""
      if (shared && !adds) {
        return {
          error: `${kept}What is already there cannot be changed or removed from here. Use scope "person" for the memory of the person who started this thread, or leave it.`,
        }
      }
      if (person === null) {
        return {
          error: shared
            ? `${kept}No person started this thread, so there is no personal memory to save it to instead. Nothing was saved.`
            : 'No person started this thread, so there is no personal memory here. Use scope "workspace".',
        }
      }
      // A person's memory is theirs: someone else writing in their thread cannot have it changed,
      // or they could name that person's computer as a place and so have it used.
      if (info.answering !== null && info.answering !== createdBy) {
        return {
          error: shared
            ? `${kept}The personal memory here belongs to the person who started this thread, and someone else is asking. Nothing was saved.`
            : 'The personal memory here belongs to the person who started this thread, and someone else is asking. Use scope "workspace", or leave it.',
        }
      }
      return {
        workspaceId: person,
        label: "the person's memory",
        moved: shared ? ` ${MOVED}` : "",
      }
    }

    const used = (value: Memory) => `${value.notes.length}/${value.limits.notes} characters`

    bb.agent.extend({
      sections: [
        section("memory", async () => {
          const { home, person, personal } = await where()
          // Where it cannot be said whether this is a session on a place, nobody's memory is
          // shown rather than perhaps the wrong one.
          let place: Awaited<ReturnType<typeof placeOf>>
          try {
            place = await placeOf()
          } catch (error) {
            bb.log.warn("Where this thread is could not be read", { reason: reason(error) })
            return "Memory could not be read just now."
          }
          if (place !== null) {
            return memoryText({
              workspace: await load(home),
              personal: false,
              place: {
                words: wordsOf(place),
                private: place.private,
                notes: await loadPlace(home, place.channelId),
              },
            })
          }
          const shared = await load(home)
          return memoryText({
            workspace: shared,
            person: person === null || personal ? null : await load(person),
            personal,
            // Asked each time: a thread can be made private, or stop being it.
            private: !personal && (await thread.info()).private,
          })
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
                description: "The line, for add and replace. All the notes, for rewrite.",
              }),
            ),
            match: Type.Optional(
              Type.String({ description: "Text that picks the line, for replace and remove." }),
            ),
          }),
          replay: "safe",
          execute: async (args) => {
            const to = await target(args.scope, args.action === "add", args.action)
            if ("error" in to) return refused(to.error)
            const { workspaceId, channelId } = to
            if (channelId !== undefined) {
              try {
                const now = keepPlace(
                  args.action === "rewrite"
                    ? await bb.call(memory.setPlaceNotes, {
                        workspaceId,
                        channelId,
                        notes: args.content ?? fail("invalid", '"rewrite" needs content.'),
                      })
                    : await bb.call(memory.editPlaceNotes, {
                        workspaceId,
                        channelId,
                        action: args.action,
                        ...(args.content === undefined ? {} : { content: args.content }),
                        ...(args.match === undefined ? {} : { match: args.match }),
                      }),
                )
                const size = `${now.notes.length}/${now.limit} characters`
                return text(
                  args.action === "rewrite"
                    ? `Saved. All of ${to.label} was replaced: ${size}.`
                    : `Saved to ${to.label}: ${size}.`,
                )
              } catch (error) {
                return refused(reason(error))
              }
            }
            try {
              if (args.action === "rewrite") {
                if (args.content === undefined) return refused('"rewrite" needs content.')
                const now = keep(
                  await bb.call(memory.setNotes, { workspaceId, notes: args.content }),
                )
                return text(`Saved. All of ${to.label} was replaced: ${used(now)}.`)
              }
              const now = keep(
                await bb.call(memory.editNotes, {
                  workspaceId,
                  action: args.action,
                  ...(args.content === undefined ? {} : { content: args.content }),
                  ...(args.match === undefined ? {} : { match: args.match }),
                }),
              )
              return text(`Saved to ${to.label}: ${used(now)}.${to.moved}`)
            } catch (error) {
              return refused(reason(error))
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
                description: "What people call it, for example bb-150k. For save and remove.",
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
                description: "An address to clone it from, where it is not on a machine yet.",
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
                description: "How to set up a fresh copy, for example pnpm install.",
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
            const place = await placeOf()
            if (args.action === "list" || args.action === "search") {
              const { home, person, personal } = await where()
              // Asked for, so read now: another thread may have saved one a moment ago.
              read.clear()
              const shared = await load(home)
              // A session on a place reads the workspace's places only.
              const own = place !== null || person === null || personal ? null : await load(person)
              const known: ScopedPlace[] = [
                ...shared.places.map((one): ScopedPlace =>
                  own === null ? { place: one } : { place: one, scope: "workspace" },
                ),
                ...(own?.places ?? []).map((one): ScopedPlace => ({ place: one, scope: "person" })),
              ]
              const lines = (found: ScopedPlace[]) =>
                found.map((one) => placeLine(one.place, one.scope)).join("\n")
              if (known.length === 0) return text("No places are saved yet.")
              if (args.action === "list") return text(lines(byRecency(known)))
              if (args.query === undefined || args.query.trim() === "") {
                return refused('"search" needs a query: words to find in a place.')
              }
              const found = searchPlaces(known, args.query)
              return text(
                found.length === 0
                  ? `No place has any of those words, out of ${known.length}. Try other words, or "list" to see them all.`
                  : `${found.length} of ${known.length} places match:\n${lines(found)}`,
              )
            }
            if (args.name === undefined) return refused(`"${args.action}" needs a name.`)
            // A place keeps notes, not places: where work lives is the team's to know.
            if (args.scope === "channel") {
              return refused(
                place === null
                  ? 'This thread is not a session on a channel. Use scope "workspace" or "person".'
                  : `A channel keeps notes and no places of its own. ${
                      place.private
                        ? "From a private place nothing is written to the workspace's places either."
                        : 'Save it with scope "workspace", which the whole team reads.'
                    }`,
              )
            }
            const to = await target(
              args.scope ?? (place === null ? undefined : "workspace"),
              args.action === "save",
              args.action,
            )
            if ("error" in to) return refused(to.error)
            const { workspaceId } = to
            try {
              if (args.action === "remove") {
                const now = keep(
                  await bb.call(memory.removePlace, { workspaceId, name: args.name }),
                )
                return text(
                  `Removed "${args.name}" from ${to.label}, which now holds ${now.places.length} ${now.places.length === 1 ? "place" : "places"}.`,
                )
              }
              const { action: _action, scope: _scope, query: _query, name, ...fields } = args
              const now = keep(await bb.call(memory.setPlace, { workspaceId, name, ...fields }))
              const place = now.places.find(sameName(name!))
              return text(
                `Saved to ${to.label} (${now.places.length} ${now.places.length === 1 ? "place" : "places"}):\n${
                  place === undefined ? name : placeLine(place)
                }${to.moved === "" ? "" : `\n${to.moved.trim()}`}`,
              )
            } catch (error) {
              return refused(reason(error))
            }
          },
        }),
      ],
    })
  },
})
