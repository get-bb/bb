import { createEnvironmentProjectAtoms } from "~/model/state/projects";
import type { PlaceEntry, PlaceFile } from "@bb-box/agents-client/panels";
import {
  normalizeProjectPathForComparison,
  resolveWorkspaceFilePath,
} from "@bb-box/agents-shared/path";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { panelQueryFamily } from "./panelQuery";
import { threadRowsKnownAtom } from "./threadRows";

export const environmentProjects = createEnvironmentProjectAtoms({
  threadsKnownAtom: threadRowsKnownAtom,
});

// agents: what is in a thread's place, over the page's panels (`@bb-box/agents-client`'s
// `files`: the machines plugin's `listDir`, `search` and `readFile`). `cwd` is the place as the
// page names it (`dc://...`); paths are from its root.

/** What the page learned of a path from the listings and reads it was answered. */
export interface FileMetadata {
  readonly kind: PlaceEntry["kind"];
  readonly byteLength?: number;
}

const METADATA_LIMIT = 1024;
const metadata = new Map<string, FileMetadata>();
const metadataFamily = Atom.family((path: string) =>
  Atom.make<FileMetadata | null>(metadata.get(path) ?? null).pipe(
    Atom.withLabel(`agents-file-metadata:${path}`),
  ),
);
function remember(cwd: string, path: string, value: FileMetadata): void {
  const key = normalizeProjectPathForComparison(
    resolveWorkspaceFilePath(path, cwd),
  );
  const before = metadata.get(key);
  const next = before?.kind === value.kind ? { ...before, ...value } : value;
  if (before?.kind === next.kind && before.byteLength === next.byteLength)
    return;
  metadata.delete(key);
  metadata.set(key, next);
  if (metadata.size > METADATA_LIMIT) {
    const oldest = metadata.keys().next().value;
    if (oldest !== undefined) metadata.delete(oldest);
  }
  appAtomRegistry.set(metadataFamily(key), next);
}

export const projectEnvironment = {
  /**
   * What is known of an absolute path: whether it is a file or a folder, from the listings and
   * reads the page was answered. A path none of them named stays unknown; nothing is asked.
   */
  fileMetadata: (path: string) =>
    metadataFamily(normalizeProjectPathForComparison(path)),
  listEntries: panelQueryFamily<
    { readonly cwd: string; readonly directoryPath?: string },
    { readonly entries: ReadonlyArray<PlaceEntry>; readonly truncated: boolean }
  >({
    label: "agents-files:list",
    staleTimeMs: 30_000,
    run: async (panels, input) => {
      const listed = await panels.files.list(
        input.cwd,
        input.directoryPath ?? "",
      );
      for (const entry of listed.entries)
        remember(input.cwd, entry.path, { kind: entry.kind });
      return listed;
    },
  }),
  searchEntries: panelQueryFamily<
    {
      readonly cwd: string;
      readonly query: string;
      readonly limit: number;
      readonly kind?: PlaceEntry["kind"];
      readonly imageOnly?: boolean;
    },
    { readonly entries: ReadonlyArray<PlaceEntry>; readonly truncated: boolean }
  >({
    label: "agents-files:search",
    staleTimeMs: 15_000,
    run: async (panels, input) => {
      const found = await panels.files.search(
        input.cwd,
        input.query,
        input.limit,
        input.kind,
      );
      for (const entry of found.entries)
        remember(input.cwd, entry.path, { kind: entry.kind });
      return found;
    },
  }),
  readFile: panelQueryFamily<
    { readonly cwd: string; readonly relativePath: string },
    PlaceFile
  >({
    label: "agents-files:read",
    staleTimeMs: 30_000,
    run: async (panels, input) => {
      const file = await panels.files.read(input.cwd, input.relativePath);
      remember(input.cwd, file.path, { kind: "file", byteLength: file.size });
      return file;
    },
  }),
};
