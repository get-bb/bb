import { normalizeHostPath } from "@bb/domain";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginCliContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  AUTO_ADD_DOMAINS_SETTING,
  AUTO_ADD_FILE_EXTENSIONS_SETTING,
  AUTO_ADD_FILE_LINKS_SETTING,
  AUTO_ADD_WEB_LINKS_SETTING,
  DEFAULT_AUTO_ADD_FILE_EXTENSIONS,
  SAVE_SOURCES_TOOL,
  SHOW_SITE_ICONS_SETTING,
  sameSourceRef,
  sourceTarget,
  sourcesRpcContract,
  threadSourcesTag,
  type SourceKind,
  type SourceRef,
  type ThreadSource,
} from "./contract.js";
import {
  bindFile,
  fileTargetOf,
  type FileBindingContext,
} from "./file-binding.js";
import {
  SOURCE_EVENT_TYPES,
  isFolderPath,
  normalizeFilePath,
  normalizeUrl,
  refsInEvent,
  type FoundRef,
} from "./references.js";
import {
  SOURCES_MIGRATIONS,
  createSourcesStore,
  type MovePinnedResult,
  type SeenRef,
  type StoredSource,
} from "./store.js";
import {
  isVisible,
  parseDomainList,
  parseFileExtensions,
} from "./visibility.js";

const EVENT_PAGE_SIZE = 100;
const PATHS_EXIST_BATCH = 200;
const CHECKED_KINDS: ReadonlySet<SourceKind> = new Set([
  "message",
  "agent",
  "added",
  "saved",
]);
const RELATIVE_FILE =
  /^(?:\.{1,2}\/)?[\w@.+-]+(?:\/[\w@.+ -]+)*\.[A-Za-z0-9]{1,10}$/;
const RELATIVE_FOLDER = /^(?:\.{1,2}\/)?[\w@.+-]+(?:\/[\w@.+ -]+)*$/;

const saveSourcesParameters = z.object({
  sources: z
    .array(
      z.object({
        target: z
          .string()
          .min(1)
          .max(4096)
          .describe(
            "An http(s) URL, or a file path (absolute or relative to the workspace)",
          ),
        title: z
          .string()
          .max(300)
          .optional()
          .describe("A short name to show instead of the host or file name"),
      }),
    )
    .min(1)
    .max(20),
});

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const THREAD_OPTION = {
  type: "string",
  description: "Thread whose sources to change; defaults to this thread",
  placeholder: "thread-id",
} as const;

const HOST_OPTION = {
  type: "string",
  description:
    "Machine the file is on; defaults to the machine the thread opens its file links on",
  placeholder: "host-id",
} as const;

const TARGET_POSITIONAL = {
  name: "target",
  description: "An http(s) URL or a file path, as bb sources list shows it",
  required: true,
} as const;

function parseRef(
  raw: string,
  title: string | null,
  kind: SourceKind,
  hostId: string | null = null,
): FoundRef | null {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const url = normalizeUrl(trimmed);
    return url === null
      ? null
      : { type: "link", target: url, hostId: null, folder: false, title, kind };
  }
  const path = normalizeFilePath(trimmed);
  if (path === null) return null;
  const folder = isFolderPath(trimmed);
  const relative = folder ? RELATIVE_FOLDER : RELATIVE_FILE;
  if (normalizeHostPath(path) === null && !relative.test(path)) {
    return null;
  }
  return { type: "file", target: path, hostId, folder, title, kind };
}

function cleanTitle(title: string | null | undefined): string | null {
  const trimmed = title?.trim() ?? "";
  return trimmed.length === 0 ? null : trimmed;
}

function basename(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

function sourceName(source: ThreadSource): string {
  if (source.title !== null) return source.title;
  return source.type === "link" ? source.host : basename(source.path);
}

function sourceLine(source: ThreadSource): string {
  const pin = source.pinned ? "* " : "  ";
  return (
    pin +
    source.type +
    "\t" +
    sourceName(source) +
    "\t" +
    sourceTarget(source) +
    "\t" +
    source.kinds.join(",")
  );
}

function requiredThreadId(
  requested: string | undefined,
  context: PluginCliContext,
): string {
  const threadId = requested ?? context.threadId;
  if (threadId === undefined) {
    throw new PluginCliError(
      "A thread id is required outside a thread: pass --thread <thread-id>.",
      { code: "missing_thread_id", exitCode: 2 },
    );
  }
  return threadId;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function present(source: StoredSource): ThreadSource {
  const fields = {
    title: source.title,
    kinds: source.kinds,
    mentions: source.mentions,
    pinned: source.pinned,
    firstSeenAt: source.firstSeenAt,
    lastSeenAt: source.lastSeenAt,
    chosenAt: source.chosenAt,
  };
  if (source.type === "link") {
    return {
      type: "link",
      url: source.target,
      host: hostOf(source.target),
      ...fields,
    };
  }
  return {
    type: "file",
    path: source.target,
    hostId: source.file.hostId,
    folder: source.folder,
    fileTarget: fileTargetOf(source.file),
    exists: source.exists,
    ...fields,
  };
}

function cannotPlace(target: string): Error {
  return new Error(
    "Cannot tell which machine " +
      target +
      " is on: use an absolute path, or a thread with a workspace",
  );
}

export default function sourcesPlugin(bb: BbPluginApi): void {
  const settings = bb.settings.define({
    [AUTO_ADD_WEB_LINKS_SETTING]: {
      type: "boolean",
      label: "Auto add web links",
      description:
        "Add the http(s) links found in messages and the agent's replies.",
      default: true,
    },
    [AUTO_ADD_FILE_LINKS_SETTING]: {
      type: "boolean",
      label: "Auto add file links",
      description:
        "Add the local files linked or attached in messages and the agent's replies.",
      default: true,
    },
    [AUTO_ADD_DOMAINS_SETTING]: {
      type: "string",
      label: "Auto add web link domains",
      description:
        "Auto add web links only on these domains or their subdomains, one per line, such as github.com. Leave empty for any domain.",
      experimental_multiline: true,
      default: "",
    },
    [AUTO_ADD_FILE_EXTENSIONS_SETTING]: {
      type: "string",
      label: "Auto add file extensions",
      description:
        "Auto add file links only with these extensions, one per line, such as md or png. Leave empty for any file.",
      experimental_multiline: true,
      default: DEFAULT_AUTO_ADD_FILE_EXTENSIONS,
    },
    [SHOW_SITE_ICONS_SETTING]: {
      type: "boolean",
      label: "Show site icons",
      description:
        "Shows each site's icon, fetched from Google using only the site's domain. Local and private addresses are never sent.",
      default: true,
    },
  });
  settings.onChange(() => bb.rpc.experimental_invalidateAll());

  const db = bb.storage.database();
  bb.storage.migrate(db, SOURCES_MIGRATIONS);
  const store = createSourcesStore(db);
  const trackingSince = store.trackingSince(Date.now());

  const pending = new Map<string, Promise<boolean>>();
  const queued = new Map<string, Promise<boolean>>();

  async function bindingContext(threadId: string): Promise<FileBindingContext> {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.environmentId === null) {
      const config = await bb.sdk.system.config();
      return { environment: null, primaryHostId: config.primaryHostId };
    }
    const environment = await bb.sdk.environments
      .get({ environmentId: thread.environmentId })
      .catch(() => null);
    return {
      environment:
        environment === null
          ? null
          : {
              id: environment.id,
              hostId: environment.hostId,
              path: environment.path,
            },
      primaryHostId: null,
    };
  }

  function lazyContext(threadId: string): () => Promise<FileBindingContext> {
    let context: Promise<FileBindingContext> | null = null;
    return () => (context ??= bindingContext(threadId));
  }

  async function checkExistence(
    paths: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<Map<string, boolean | undefined>> {
    const results = new Map<string, boolean | undefined>();
    await Promise.all(
      [...paths].map(async ([hostId, hostPaths]) => {
        const all = [...hostPaths];
        for (let start = 0; start < all.length; start += PATHS_EXIST_BATCH) {
          const batch = all.slice(start, start + PATHS_EXIST_BATCH);
          const existence = await bb.sdk.hosts
            .pathsExist({ hostId, paths: batch })
            .then((result) => result.existence)
            .catch((error: unknown) => {
              bb.log.warn(
                "checking files on " +
                  hostId +
                  " failed: " +
                  (error instanceof Error ? error.message : String(error)),
              );
              return null;
            });
          for (const path of batch) {
            results.set(hostId + "\0" + path, existence?.[path]);
          }
        }
      }),
    );
    return results;
  }

  async function sightings(
    context: () => Promise<FileBindingContext>,
    refs: readonly (FoundRef & { seenAt: number })[],
  ): Promise<(SeenRef | null)[]> {
    const resolved = refs.some((ref) => ref.type === "file")
      ? await context()
      : null;
    const bound = refs.map((ref) => ({
      ref,
      binding:
        ref.type === "file" && resolved !== null
          ? bindFile(ref.target, ref.hostId, resolved)
          : null,
    }));
    const toCheck = new Map<string, Set<string>>();
    for (const { ref, binding } of bound) {
      if (binding === null || !CHECKED_KINDS.has(ref.kind)) continue;
      const paths = toCheck.get(binding.hostId) ?? new Set<string>();
      paths.add(binding.path);
      toCheck.set(binding.hostId, paths);
    }
    const existence =
      toCheck.size === 0 ? new Map() : await checkExistence(toCheck);
    return bound.map(({ ref, binding }): SeenRef | null => {
      const seen = {
        title: ref.title,
        kind: ref.kind,
        seenAt: ref.seenAt,
      };
      if (ref.type === "link") {
        return { ...seen, type: "link", target: ref.target, file: null };
      }
      if (binding === null) return null;
      const exists = existence.get(binding.hostId + "\0" + binding.path);
      return {
        ...seen,
        type: "file",
        target: binding.path,
        file: {
          binding,
          folder: ref.folder,
          exists: exists ?? null,
          checked: exists !== undefined,
        },
      };
    });
  }

  async function resolveRef(
    threadId: string,
    raw: string,
    hostId: string | null,
  ): Promise<SourceRef> {
    const ref = parseRef(raw, null, "added", hostId);
    if (ref === null) return { target: raw.trim(), hostId };
    if (ref.type === "link") return { target: ref.target, hostId: null };
    const binding = bindFile(
      ref.target,
      ref.hostId,
      await bindingContext(threadId),
    );
    return binding === null
      ? { target: ref.target, hostId }
      : { target: binding.path, hostId: binding.hostId };
  }

  async function startingCursor(threadId: string): Promise<number> {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.createdAt >= trackingSince) return 0;
    const [lastTurn] = await bb.sdk.threads.events.list({
      threadId,
      order: "desc",
      limit: 1,
      types: ["client/turn/requested"],
    });
    if (lastTurn !== undefined) return lastTurn.seq - 1;
    const [latest] = await bb.sdk.threads.events.list({
      threadId,
      order: "desc",
      limit: 1,
    });
    return latest?.seq ?? 0;
  }

  async function catchUp(threadId: string): Promise<boolean> {
    const stored = store.cursor(threadId);
    let cursor = stored ?? (await startingCursor(threadId));
    if (stored === null) store.record(threadId, [], cursor);
    let changed = false;
    const context = lazyContext(threadId);
    for (;;) {
      const page = await bb.sdk.threads.events.list({
        threadId,
        afterSeq: cursor,
        order: "asc",
        limit: EVENT_PAGE_SIZE,
        types: [...SOURCE_EVENT_TYPES],
      });
      const last = page.at(-1);
      if (last === undefined) break;
      const refs = (
        await sightings(
          context,
          page.flatMap((row) =>
            refsInEvent(row).map((ref) => ({ ...ref, seenAt: row.createdAt })),
          ),
        )
      ).filter((ref) => ref !== null);
      if (store.record(threadId, refs, last.seq)) changed = true;
      cursor = last.seq;
      if (page.length < EVENT_PAGE_SIZE) break;
    }
    return changed;
  }

  function index(threadId: string): Promise<boolean> {
    const waiting = queued.get(threadId);
    if (waiting !== undefined) return waiting;
    const previous = pending.get(threadId) ?? Promise.resolve(false);
    const next = previous
      .catch(() => false)
      .then(() => {
        queued.delete(threadId);
        return catchUp(threadId);
      });
    queued.set(threadId, next);
    pending.set(threadId, next);
    void next
      .catch(() => false)
      .finally(() => {
        if (pending.get(threadId) === next) pending.delete(threadId);
      });
    return next;
  }

  function changed(threadId: string): void {
    bb.rpc.experimental_invalidate([threadSourcesTag(threadId)]);
  }

  async function list(threadId: string): Promise<ThreadSource[]> {
    await index(threadId);
    const values = await settings.get();
    const visibility = {
      autoAddDomains: parseDomainList(values[AUTO_ADD_DOMAINS_SETTING]),
      autoAddFileExtensions: parseFileExtensions(
        values[AUTO_ADD_FILE_EXTENSIONS_SETTING],
      ),
      autoAddWebLinks: values[AUTO_ADD_WEB_LINKS_SETTING],
      autoAddFileLinks: values[AUTO_ADD_FILE_LINKS_SETTING],
    } as const;
    return store
      .list(threadId)
      .filter((source) =>
        isVisible(
          {
            type: source.type,
            target: source.target,
            kinds: source.kinds,
            pinned: source.pinned,
            folder: source.type === "file" && source.folder,
            exists: source.type === "file" ? source.exists : null,
          },
          visibility,
        ),
      )
      .map(present);
  }

  async function add(
    threadId: string,
    raw: string,
    title: string | null,
    hostId: string | null,
    pinned: boolean,
  ): Promise<ThreadSource> {
    const ref = parseRef(raw, cleanTitle(title), "added", hostId);
    if (ref === null) {
      throw new Error("Not an http(s) URL or a file path: " + raw);
    }
    await bb.sdk.threads.get({ threadId });
    await index(threadId);
    const [seen = null] = await sightings(lazyContext(threadId), [
      { ...ref, seenAt: Date.now() },
    ]);
    if (seen === null) throw cannotPlace(ref.target);
    const source = present(store.add(threadId, seen, pinned));
    changed(threadId);
    return source;
  }

  async function remove(
    threadId: string,
    raw: string,
    hostId: string | null,
  ): Promise<boolean> {
    await index(threadId);
    const removed = store.remove(
      threadId,
      await resolveRef(threadId, raw, hostId),
    );
    if (removed) changed(threadId);
    return removed;
  }

  async function setPinned(
    threadId: string,
    raw: string,
    hostId: string | null,
    pinned: boolean,
  ): Promise<ThreadSource | null> {
    await index(threadId);
    const source = store.setPinned(
      threadId,
      await resolveRef(threadId, raw, hostId),
      pinned,
    );
    changed(threadId);
    return source === null ? null : present(source);
  }

  async function pinnedOrder(threadId: string): Promise<SourceRef[]> {
    await index(threadId);
    return store
      .list(threadId)
      .filter((source) => source.pinned)
      .map((source) => ({
        target: source.target,
        hostId: source.type === "file" ? source.file.hostId : null,
      }));
  }

  async function movePinned(
    threadId: string,
    moving: SourceRef,
    before: SourceRef | null,
  ): Promise<MovePinnedResult> {
    await index(threadId);
    const result = store.movePinned(threadId, moving, before);
    if (result.kind === "moved") changed(threadId);
    return result;
  }

  async function save(
    threadId: string,
    items: readonly { target: string; title?: string | undefined }[],
  ): Promise<{ saved: ThreadSource[]; skipped: string[] }> {
    await index(threadId);
    const now = Date.now();
    const skipped: string[] = [];
    const refs: (FoundRef & { seenAt: number })[] = [];
    for (const item of items) {
      const ref = parseRef(item.target, cleanTitle(item.title), "saved");
      if (ref === null) {
        skipped.push(item.target + ": not an http(s) URL or a file path");
      } else {
        refs.push({ ...ref, seenAt: now });
      }
    }
    const seen = await sightings(lazyContext(threadId), refs);
    const saved: ThreadSource[] = [];
    for (const [position, ref] of seen.entries()) {
      if (ref === null) {
        const target = refs[position]?.target ?? "";
        skipped.push(target + ": " + cannotPlace(target).message);
        continue;
      }
      const source = store.save(threadId, ref);
      if (source === null) {
        skipped.push(ref.target + ": the user removed it from Sources");
      } else {
        saved.push(present(source));
      }
    }
    if (saved.length > 0) changed(threadId);
    return { saved, skipped };
  }

  bb.agents.registerTool({
    name: SAVE_SOURCES_TOOL,
    description:
      "Save links or files to this thread's Sources list, in the thread context card, so the user can find them again. Use it for things worth coming back to: docs, pull requests, dashboards, designs, reports, key files. Saved sources always show, whatever the user's Sources settings.",
    instructions:
      "Sources also collects links and files from the conversation by itself, filtered by the user's settings. When you find something the user will want to come back to, save it with " +
      SAVE_SOURCES_TOOL +
      " so it always shows. Save sparingly: a few useful sources, not every link you mention.",
    presentation: {
      label: { pending: "Saving sources", completed: "Saved sources" },
      icon: { glyph: "Link" },
    },
    parameters: saveSourcesParameters,
    async execute({ sources }, { threadId }) {
      const { saved, skipped } = await save(threadId, sources);
      const lines = [
        ...saved.map((source) => "Saved " + sourceTarget(source)),
        ...skipped.map((reason) => "Skipped " + reason),
      ];
      const text = lines.join("\n");
      return saved.length === 0
        ? { content: [{ type: "text", text }], isError: true }
        : text;
    },
  });

  bb.events.on("experimental_thread.events", ({ thread }) => {
    index(thread.id).then(
      (didChange) => {
        if (didChange) changed(thread.id);
      },
      (error: unknown) => {
        bb.log.warn(
          "indexing sources of " +
            thread.id +
            " failed: " +
            (error instanceof Error ? error.message : String(error)),
        );
      },
    );
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    store.deleteThread(thread.id);
  });

  bb.rpc.register(
    sourcesRpcContract,
    {
      async list({ threadId }) {
        return { sources: await list(threadId) };
      },
      async add({ threadId, target, title, hostId, pinned }) {
        return {
          source: await add(threadId, target, title, hostId, pinned),
        };
      },
      async remove({ threadId, target, hostId }) {
        return { removed: await remove(threadId, target, hostId) };
      },
      async setPinned({ threadId, target, hostId, pinned }) {
        return { source: await setPinned(threadId, target, hostId, pinned) };
      },
      async movePinned({ threadId, target, hostId, before }) {
        const result = await movePinned(
          threadId,
          await resolveRef(threadId, target, hostId),
          before === null
            ? null
            : await resolveRef(threadId, before.target, before.hostId),
        );
        if (result.kind === "not_pinned") {
          throw new Error(
            "Not a pinned source in the thread: " + result.source.target,
          );
        }
        return { moved: true };
      },
    },
    { experimental_discoverable: true },
  );

  function notFound(target: string): PluginCliError {
    return new PluginCliError("No such source in the thread: " + target, {
      code: "not_found",
      hint: "Run bb sources list to see what the thread has.",
    });
  }

  function notPinned(target: string): PluginCliError {
    return new PluginCliError("Not a pinned source in the thread: " + target, {
      code: "not_pinned",
      hint: "Pin it first with bb sources pin, or run bb sources list; pinned sources start with *.",
    });
  }

  bb.cli.register(
    defineCli({
      name: "sources",
      summary: "List and manage the links and files a thread has referenced",
      description:
        "Sources collects the http(s) links and local files a thread references (links in messages and the agent's replies, and files linked or attached in them) and shows them in the thread context card. Its settings decide which are listed.",
      usageErrorExitCode: 2,
      commands: {
        list: cliCommand({
          summary:
            "List a thread's sources: pinned first in your order, then newest first",
          positionals: [
            {
              name: "thread-id",
              description: "Thread to list; defaults to this thread",
            },
          ],
          options: {
            json: JSON_OPTION,
            markdown: {
              type: "boolean",
              description: "Print a Markdown list",
            },
          },
          async run(input, context) {
            const threadId = requiredThreadId(
              input.positionals["thread-id"],
              context,
            );
            const sources = await list(threadId);
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ sources }, null, 2) + "\n",
              };
            }
            if (sources.length === 0) {
              return {
                exitCode: 0,
                stdout: "No sources in this thread yet.\n",
              };
            }
            const lines = input.options.markdown
              ? sources.map(
                  (source) =>
                    "- [" +
                    sourceName(source) +
                    "](" +
                    sourceTarget(source) +
                    ")",
                )
              : sources.map(sourceLine);
            return { exitCode: 0, stdout: lines.join("\n") + "\n" };
          },
        }),
        add: cliCommand({
          summary: "Add a link or file to a thread's sources",
          positionals: [TARGET_POSITIONAL],
          options: {
            title: {
              type: "string",
              description: "Title to show instead of the host or file name",
              placeholder: "title",
            },
            host: HOST_OPTION,
            pin: {
              type: "boolean",
              description: "Pin it to the top of the list",
            },
            thread: THREAD_OPTION,
            json: JSON_OPTION,
          },
          async run(input, context) {
            const threadId = requiredThreadId(input.options.thread, context);
            const target = input.positionals.target;
            if (parseRef(target, null, "added") === null) {
              throw new PluginCliError(
                "Not an http(s) URL or a file path: " + target,
                { code: "invalid_target", exitCode: 2 },
              );
            }
            const source = await add(
              threadId,
              target,
              input.options.title ?? null,
              input.options.host ?? null,
              input.options.pin === true,
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ source }, null, 2) + "\n"
                : "Added " + sourceTarget(source) + "\n",
            };
          },
        }),
        remove: cliCommand({
          summary: "Remove a source; later mentions do not bring it back",
          positionals: [TARGET_POSITIONAL],
          options: { host: HOST_OPTION, thread: THREAD_OPTION },
          async run(input, context) {
            const threadId = requiredThreadId(input.options.thread, context);
            const target = input.positionals.target;
            const host = input.options.host ?? null;
            if (!(await remove(threadId, target, host))) throw notFound(target);
            return { exitCode: 0, stdout: "Removed " + target + "\n" };
          },
        }),
        pin: cliCommand({
          summary: "Pin a source to the top of the list",
          positionals: [TARGET_POSITIONAL],
          options: { host: HOST_OPTION, thread: THREAD_OPTION },
          async run(input, context) {
            const threadId = requiredThreadId(input.options.thread, context);
            const target = input.positionals.target;
            const host = input.options.host ?? null;
            if ((await setPinned(threadId, target, host, true)) === null) {
              throw notFound(target);
            }
            return { exitCode: 0, stdout: "Pinned " + target + "\n" };
          },
        }),
        move: cliCommand({
          summary: "Reorder a pinned source among the pinned sources",
          positionals: [TARGET_POSITIONAL],
          options: {
            before: {
              type: "string",
              description: "Pinned source to move it above",
              placeholder: "target",
            },
            after: {
              type: "string",
              description: "Pinned source to move it below",
              placeholder: "target",
            },
            first: {
              type: "boolean",
              description: "Move it to the top of the pinned sources",
            },
            last: {
              type: "boolean",
              description: "Move it to the bottom of the pinned sources",
            },
            host: HOST_OPTION,
            thread: THREAD_OPTION,
          },
          async run(input, context) {
            const threadId = requiredThreadId(input.options.thread, context);
            const target = input.positionals.target;
            const { before, after, first, last } = input.options;
            const chosen = [
              before !== undefined,
              after !== undefined,
              first === true,
              last === true,
            ].filter(Boolean).length;
            if (chosen !== 1) {
              throw new PluginCliError(
                "Pass exactly one of --before, --after, --first or --last",
                { code: "invalid_position", exitCode: 2 },
              );
            }
            const order = await pinnedOrder(threadId);
            const moving = await resolveRef(
              threadId,
              target,
              input.options.host ?? null,
            );
            const rest = order.filter((item) => !sameSourceRef(item, moving));
            let anchor: SourceRef | null;
            if (before !== undefined) {
              anchor = await resolveRef(threadId, before, null);
            } else if (after !== undefined) {
              const below = await resolveRef(threadId, after, null);
              const position = rest.findIndex((item) =>
                sameSourceRef(item, below),
              );
              if (position === -1) throw notPinned(after);
              anchor = rest[position + 1] ?? null;
            } else {
              anchor = first === true ? (rest[0] ?? null) : null;
            }
            const result = await movePinned(threadId, moving, anchor);
            if (result.kind === "not_pinned") {
              throw notPinned(result.source.target);
            }
            return { exitCode: 0, stdout: "Moved " + target + "\n" };
          },
        }),
        unpin: cliCommand({
          summary: "Unpin a source",
          positionals: [TARGET_POSITIONAL],
          options: { host: HOST_OPTION, thread: THREAD_OPTION },
          async run(input, context) {
            const threadId = requiredThreadId(input.options.thread, context);
            const target = input.positionals.target;
            const host = input.options.host ?? null;
            if ((await setPinned(threadId, target, host, false)) === null) {
              throw notFound(target);
            }
            return { exitCode: 0, stdout: "Unpinned " + target + "\n" };
          },
        }),
      },
    }),
  );
}
