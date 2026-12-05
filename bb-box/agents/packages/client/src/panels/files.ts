// The Files panel, the composer's `@` search and a reply's links to files: what is in a thread's
// place, from its machine (`machines.listDir`, `search`, `readFile`). Paths are from the place's
// root; one that climbs out of it is refused here and on the machine. `.git` and bb box's own
// `.bb-box` folder (its program's, and attachments) are left out.
import type {
  DirListing,
  FileRead,
  FoundEntry,
  SearchResult,
} from "@bb-box/agents-protocol";
import { within, type Call, type Places } from "./places.ts";

/** bb box's own folder in a machine's home: not something a thread works on. */
const DAEMON_FOLDER = ".bb-box";

/** Something in a place, by its path from the place's root. */
export type PlaceEntry = FoundEntry;

/** A text file of a place, as read. */
export type PlaceFile = { path: string; text: string; size: number };

/**
 * Why a file could not be shown: it is outside the place, not text, too large, a folder, or not
 * there.
 */
export type FileReadFailure =
  | "outside"
  | "binary"
  | "tooLarge"
  | "folder"
  | "missing";

export class FileReadError extends Error {
  // Declared, not a parameter property: Node runs this file as it is (the bench), stripping types.
  readonly reason: FileReadFailure;
  constructor(reason: FileReadFailure, message: string) {
    super(message);
    this.reason = reason;
    this.name = "FileReadError";
  }
}

const byKindThenPath = (a: PlaceEntry, b: PlaceEntry) =>
  a.kind === b.kind
    ? a.path.localeCompare(b.path)
    : a.kind === "directory"
      ? -1
      : 1;

export type Files = ReturnType<typeof createFiles>;

export function createFiles(options: { call: Call; places: Places }) {
  const { call, places } = options;
  const listDir = (threadId: string, machine: string, path: string) =>
    call("machines.listDir", {
      threadId,
      machine,
      path,
    }) as Promise<DirListing>;

  return {
    /** What is in a folder of the place (`""` for its root), folders first. */
    async list(
      key: string,
      folder = "",
    ): Promise<{ entries: PlaceEntry[]; truncated: boolean }> {
      const place = await places.needPlace(key);
      const inside = folder.replace(/^\/+|\/+$/g, "");
      const directory = within(place.path, inside);
      if (directory === undefined)
        throw new Error("That folder is outside where the thread works.");
      const listed = await listDir(place.threadId, place.machine, directory);
      const entries = listed.entries
        .filter(
          (entry) =>
            entry.name !== ".git" &&
            !(inside === "" && entry.name === DAEMON_FOLDER),
        )
        .map((entry): PlaceEntry => ({
          path: inside === "" ? entry.name : `${inside}/${entry.name}`,
          kind: entry.kind === "directory" ? "directory" : "file",
        }))
        .sort(byKindThenPath);
      return { entries, truncated: listed.truncated };
    },

    /**
     * Files and folders whose names hold `query`, at most `limit`; with no query, what is at the
     * root. A place that is no longer the thread's finds nothing.
     */
    async search(
      key: string,
      query: string,
      limit: number,
      kind?: PlaceEntry["kind"],
    ): Promise<{ entries: PlaceEntry[]; truncated: boolean }> {
      const place = await places.placeAt(key);
      if (place === undefined) return { entries: [], truncated: false };
      const asked = query.trim().replace(/^[@./]+/, "");
      const wanted = (entry: PlaceEntry) =>
        kind === undefined || entry.kind === kind;
      if (asked === "") {
        const listed = await listDir(place.threadId, place.machine, place.path);
        const entries = listed.entries
          .filter(
            (entry) => entry.name !== ".git" && entry.name !== DAEMON_FOLDER,
          )
          .map((entry): PlaceEntry => ({
            path: entry.name,
            kind: entry.kind === "directory" ? "directory" : "file",
          }))
          .filter(wanted);
        return {
          entries: entries.slice(0, limit),
          truncated: entries.length > limit,
        };
      }
      const found = (await call("machines.search", {
        threadId: place.threadId,
        machine: place.machine,
        path: place.path,
        query: asked,
        limit,
      })) as SearchResult;
      const entries = found.entries.filter(
        (entry) => wanted(entry) && !entry.path.startsWith(`${DAEMON_FOLDER}/`),
      );
      return { entries, truncated: found.truncated };
    },

    /**
     * A text file of the place, by its path from the root or its absolute path inside it.
     * Fails with a `FileReadError` saying why there is nothing to show.
     */
    async read(key: string, asked: string): Promise<PlaceFile> {
      const place = await places.needPlace(key);
      const root = place.path.replace(/\/+$/, "");
      const relative = asked.startsWith("/")
        ? asked.startsWith(`${root}/`)
          ? asked.slice(root.length + 1)
          : undefined
        : asked;
      const path =
        relative === undefined ? undefined : within(place.path, relative);
      if (relative === undefined || path === undefined) {
        throw new FileReadError(
          "outside",
          "That file is outside where the thread works.",
        );
      }
      const read = (await call("machines.readFile", {
        threadId: place.threadId,
        machine: place.machine,
        path,
      })) as FileRead;
      if (read.text !== null)
        return {
          path: relative,
          text: read.text,
          size: read.size ?? read.text.length,
        };
      if (read.binary === true)
        throw new FileReadError("binary", "This file is not text.");
      if (read.tooLarge === true)
        throw new FileReadError("tooLarge", "This file is too large to show.");
      const folder = await listDir(place.threadId, place.machine, path).then(
        () => true,
        () => false,
      );
      throw folder
        ? new FileReadError("folder", "That is a folder.")
        : new FileReadError("missing", "There is no such file.");
    },
  };
}
