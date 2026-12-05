import {
  definePlugin,
  deny,
  doc,
  fail,
  OpError,
  type ServerApi,
  threadHost,
  timeline,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import type {
  PendingRequest,
  SkillSource as StoredSkillSource,
} from "@bb-box/agents-protocol";
import { type Fetch, guardedFetch } from "@bb-box/agents-runtime";
import { machines } from "../machines/contract.ts";
import { bundledSkills } from "./bundled-skills.ts";
import {
  type ShippedSkill,
  type SkillDetail,
  type SkillRequestData,
  type SkillScope,
  type SkillSummary,
  skills,
} from "./contract.ts";
import { own } from "./own.ts";
import { fetchSkill } from "./skill-fetch.ts";
import {
  parseFrontmatter,
  renderSkill,
  SKILL_FILE,
  SkillError,
  validateSkill,
  validateSkillFile,
  validateSkillName,
  validateSkillPath,
} from "./skill-format.ts";

export { fetchSkill } from "./skill-fetch.ts";
export { parseFrontmatter, SkillError, validateSkill } from "./skill-format.ts";

/** The skill list in the prompt stops growing here; skills past it are still loadable by name. */
const PROMPT_BUDGET_CHARS = 8_000;
export const MAX_SKILLS = 200;
/**
 * All the files of one skill are one document, and a document is one row where it is kept, so
 * a skill as a whole is held well under what a row can be.
 */
export const MAX_SKILL_TOTAL_BYTES = 1024 * 1024;
/** How long what a thread read for its prompt is good for. The prompt is built on every request. */
const FRESH_MS = 5_000;
/** How much of a repository's SKILL.md is read to find its name and description. */
const FRONTMATTER_BYTES = 4096;
const MAX_REPOSITORY_SKILLS = 100;
/** The owner facing a wall of requests answers none of them. */
const MAX_OPEN = 3;
/** Ids of requests that are no longer open, kept to say "already answered" and not "no such". */
const MAX_CLOSED = 50;
/** How much of a SKILL.md a request shows whoever answers it. */
const SHOWN_CHARS = 8_000;

type SkillEntry = {
  description: string;
  source: StoredSkillSource;
  origin: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  files: string[];
};

type SkillsState = {
  /** The skills the workspace wrote or installed. The ones plugins ship are not copied here. */
  skills: Record<string, SkillEntry>;
  /** Shipped skills the workspace removed, so they are not offered again. */
  removedBundled: string[];
  /** Shipped skills the workspace switched off. */
  disabledBundled: string[];
};

/** What skills a workspace has: small, read for the prompt of every thread. */
const SkillsDoc = doc<SkillsState>("skills.list", () => ({
  skills: {},
  removedBundled: [],
  disabledBundled: [],
}));

/** A skill the agent asked to make the workspace's, as its request shows it. */
type Asked = SkillRequestData & { createdAt: number };

/** What a thread has asked the owner for and not been answered. */
const AskedDoc = doc<{ requests: Record<string, Asked>; closed: string[] }>(
  "skills.asked",
  () => ({
    requests: {},
    closed: [],
  }),
);

/** The files of one such skill, as they were when it was asked for: what the owner approves. */
const askedFilesDoc = (id: string) =>
  doc<{ files: Record<string, string> }>(`skills.asked.${id}`, () => ({
    files: {},
  }));

/** What the row of an answered request is drawn from. */
type Answered = { by: string; what: string; approved: boolean };
const ANSWERED = "skills.answered";

/** One skill's files, keyed by skill name. Kept apart from the index so the index stays small. */
const filesDoc = (name: string) =>
  doc<{ files: Record<string, string> }>(`skills.skill.${name}`, () => ({
    files: {},
  }));

function summarize(name: string, entry: SkillEntry): SkillSummary {
  return {
    name,
    description: entry.description,
    source: entry.source,
    origin: entry.origin,
    enabled: entry.enabled,
    updatedAt: entry.updatedAt,
    files: [...entry.files],
  };
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : 1;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
/** A path as one word of a shell command. */
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

const plainFetch: Fetch = (input, init) => fetch(input, init);
let network: Fetch = plainFetch;

/**
 * For tests: what stands in for the network when a skill is installed. The guard on private
 * addresses and plain http stays in front of it. Without an argument, the real network is back.
 */
export function setSkillFetch(inner?: Fetch): void {
  network = inner ?? plainFetch;
}

const INTRO = `You have skills: saved instructions for particular kinds of task. Before starting a task that one of them covers, load it with the skill tool (action "view") and follow it. When you work out how to do something you are likely to need again, save it as a skill (action "create"): it is kept for the person whose thread this is, and their next thread starts from what you learned.`;

/**
 * The prompt's section: the skills on offer by name and description, in the order given. The
 * same skills always give the same text, so the prompt's cache holds while nothing changes.
 * `known` is false when the workspace's skills could not be read.
 */
export function skillsText(
  offered: readonly SkillSummary[],
  known = true,
): string {
  const lines: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const skill of offered) {
    const line = `- ${skill.name}: ${skill.description}${
      skill.source === "repository" ? " (in this repository)" : ""
    }`;
    if (used + line.length > PROMPT_BUDGET_CHARS) omitted++;
    else {
      lines.push(line);
      used += line.length;
    }
  }
  if (omitted > 0)
    lines.push(`(${omitted} more; list them with the skill tool.)`);
  const none = known ? "(No skills yet.)" : "(Skills could not be read.)";
  return `${INTRO}\n\n${lines.length === 0 ? none : lines.join("\n")}`;
}

/**
 * Skills: saved instructions an agent loads when a task calls for them. They are stored with
 * the workspace, not on a machine, so every thread of the workspace has them, the list is in
 * the prompt without starting a machine, and they survive a machine being replaced. Loading a
 * skill copies its files to the machine the thread is working on, for any scripts it ships. A
 * repository can carry skills too, in `.agents/skills/`: those are read where they are.
 *
 * What the agent saves by itself is kept for the person whose thread it is, in their own
 * store, and goes with every thread they start. A skill for everyone is the owner's to decide:
 * the agent asks, and nothing is everyone's until the owner says yes.
 */
export const skillsPlugin = definePlugin({
  manifest: {
    id: "skills",
    name: "Skills",
    description:
      "Saved instructions the agent loads when a task calls for them: bundled, written in the workspace, installed from a URL, or carried by a repository in .agents/skills.",
  },
  contracts: [skills],
  server(bb: ServerApi) {
    // The bundled skills are one source of shipped skills, like any other plugin's.
    bb.add(skills.source, { id: "bundled", skills: () => bundledSkills() });

    bb.add(timeline.row, {
      kind: ANSWERED,
      render(data) {
        const { by, what, approved } = data as Answered;
        return approved
          ? {
              title: `${by} made it the workspace's: ${what}`,
              status: "done" as const,
            }
          : {
              title: `${by} kept it out of the workspace: ${what}`,
              status: "error" as const,
            };
      },
    });

    const store = bb.store;
    if (bb.realm === "store" && store !== null) {
      const index = store.doc(SkillsDoc);
      const changed = () =>
        bb.emit(skills.changed, {
          scope: store.person === null ? "workspace" : "person",
        });

      /** What plugins ship, by name. The first source to ship a name has it. */
      const shipped = (): Map<string, ShippedSkill> => {
        const found = new Map<string, ShippedSkill>();
        for (const source of bb.read(skills.source)) {
          let offered: ShippedSkill[] = [];
          try {
            offered = source.skills();
          } catch (error) {
            bb.log.warn("A plugin's skills could not be read", {
              source: source.id,
              reason: reason(error),
            });
          }
          for (const skill of offered) {
            try {
              validateSkill(skill.name, skill.contents);
            } catch (error) {
              bb.log.warn("A shipped skill is not valid", {
                source: source.id,
                name: skill.name,
                reason: reason(error),
              });
              continue;
            }
            if (!found.has(skill.name)) found.set(skill.name, skill);
          }
        }
        return found;
      };

      const shippedSummary = (
        skill: ShippedSkill,
        state: SkillsState,
      ): SkillSummary => ({
        name: skill.name,
        description: skill.description,
        source: "bundled",
        origin: null,
        enabled: !state.disabledBundled.includes(skill.name),
        updatedAt: 0,
        files: Object.keys(skill.contents).sort(),
        ...(skill.needsRealPrograms === true
          ? { needsRealPrograms: true }
          : {}),
      });

      /** A shipped skill this store still has as it was shipped. */
      const shippedHere = (
        name: string,
        state: SkillsState,
      ): ShippedSkill | undefined => {
        if (
          own(state.skills, name) !== undefined ||
          state.removedBundled.includes(name)
        ) {
          return undefined;
        }
        return shipped().get(name);
      };

      const list = async (): Promise<SkillSummary[]> => {
        const state = await index.get();
        const all = Object.entries(state.skills).map(([name, entry]) =>
          summarize(name, entry),
        );
        for (const skill of shipped().values()) {
          if (shippedHere(skill.name, state) !== undefined)
            all.push(shippedSummary(skill, state));
        }
        return all.sort(byName);
      };

      const get = async (name: string): Promise<SkillDetail> => {
        const state = await index.get();
        const entry = own(state.skills, name);
        if (entry !== undefined) {
          const { files } = await store.doc(filesDoc(name)).get();
          return { ...summarize(name, entry), contents: { ...files } };
        }
        const skill = shippedHere(name, state);
        if (skill === undefined)
          return fail("not_found", `There is no skill "${name}".`);
        return {
          ...shippedSummary(skill, state),
          contents: { ...skill.contents },
        };
      };

      /** Create or replace a skill from a complete set of files. */
      const save = async (
        name: string,
        files: Readonly<Record<string, string>>,
        source: StoredSkillSource,
        origin: string | null,
        create = false,
      ): Promise<SkillSummary> => {
        const description = validateSkill(name, files);
        const total = Object.values(files).reduce(
          (sum, content) => sum + bytes(content),
          0,
        );
        if (total > MAX_SKILL_TOTAL_BYTES) {
          throw new SkillError(
            `The skill's files are ${total} bytes together; the limit is ${MAX_SKILL_TOTAL_BYTES}.`,
          );
        }
        const before = await index.get();
        const was = shippedHere(name, before);
        const exists =
          own(before.skills, name) !== undefined || was !== undefined;
        if (exists && create)
          return fail("conflict", `A skill named "${name}" already exists.`);
        const full = `There are already ${MAX_SKILLS} skills. Remove one first.`;
        if (!exists && Object.keys(before.skills).length >= MAX_SKILLS)
          throw new SkillError(full);
        // The files first: an index entry always has its files, whatever happens in between.
        await store
          .doc(filesDoc(name))
          .update((state) => void (state.files = { ...files }));
        const now = bb.now();
        const saved = await index.update((state) => {
          const existing = own(state.skills, name);
          if (
            existing === undefined &&
            Object.keys(state.skills).length >= MAX_SKILLS
          ) {
            return undefined;
          }
          const previous =
            existing?.source ?? (was === undefined ? undefined : "bundled");
          const entry: SkillEntry = {
            description,
            // Editing a bundled or installed skill makes it this store's own.
            source:
              previous === undefined || previous === source ? source : "agent",
            origin: existing?.origin ?? origin,
            enabled: existing?.enabled ?? !state.disabledBundled.includes(name),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            files: Object.keys(files).sort(),
          };
          state.skills[name] = entry;
          return summarize(name, entry);
        });
        if (saved === undefined) throw new SkillError(full);
        changed();
        return saved;
      };

      /**
       * Everyone's skills are changed by a person. The agent keeps what it writes for the
       * person whose thread it is, and has to ask the owner for the rest: so no call of its own
       * changes anything here, whatever a tool was talked into trying.
       */
      /** Everyone's skills are the owner's to change: not a member's, nor the agent's by itself. */
      const notTheAgent = (caller: { door: string; role: string }) => {
        if (store.person !== null) return;
        if (caller.door === "agent") {
          deny(
            "The agent does not change everyone's skills by itself. The owner has to answer.",
          );
        }
        if (caller.role === "member") {
          deny(
            "Only the owner changes everyone's skills. Your own skills are yours to change.",
          );
        }
      };

      /** What a person or the agent can act on is said as it is; anything else is a fault. */
      const told = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
          return await run();
        } catch (error) {
          if (error instanceof SkillError)
            return fail("invalid", error.message);
          throw error;
        }
      };

      bb.implement(skills.list, async () => ({ skills: await list() }));
      bb.implement(skills.get, ({ name }) => get(name));
      bb.implement(skills.save, ({ name, files, create }, { caller }) => {
        notTheAgent(caller);
        return told(() => save(name, files, "agent", null, create === true));
      });
      // Fetch a skill from a URL somebody named and store it. Replaces a skill of the same name.
      bb.implement(skills.install, ({ url }, { caller }) => {
        notTheAgent(caller);
        return told(async () => {
          const guarded = guardedFetch(network, false);
          const fetched = await fetchSkill(url, (address, init) =>
            guarded(address, init),
          );
          validateSkillName(fetched.name);
          return save(fetched.name, fetched.files, "installed", url.trim());
        });
      });
      bb.implement(skills.setEnabled, async ({ name, enabled }, { caller }) => {
        notTheAgent(caller);
        const ships = shipped().get(name);
        const set = await index.update((state) => {
          const entry = own(state.skills, name);
          if (entry !== undefined) {
            entry.enabled = enabled;
            return summarize(name, entry);
          }
          if (ships === undefined || state.removedBundled.includes(name))
            return undefined;
          state.disabledBundled = state.disabledBundled.filter(
            (one) => one !== name,
          );
          if (!enabled) state.disabledBundled.push(name);
          return shippedSummary(ships, state);
        });
        if (set === undefined)
          return fail("not_found", `There is no skill "${name}".`);
        changed();
        return set;
      });
      bb.implement(skills.remove, async ({ name }, { caller }) => {
        notTheAgent(caller);
        const ships = shipped().has(name);
        const removed = await index.update((state) => {
          if (own(state.skills, name) !== undefined) {
            delete state.skills[name];
            return "written" as const;
          }
          if (!ships || state.removedBundled.includes(name)) return undefined;
          // A shipped skill stays removed: it is not offered from this store again.
          state.removedBundled.push(name);
          return "shipped" as const;
        });
        if (removed === undefined)
          return fail("not_found", `There is no skill "${name}".`);
        if (removed === "written") {
          await store
            .doc(filesDoc(name))
            .update((state) => void (state.files = {}));
        }
        changed();
        return { ok: true as const };
      });
      return;
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    const asked = thread.doc(AskedDoc);

    // Who started a thread never changes, so it is asked once. It is asked of `info()`, which a
    // copy loaded before the thread was set up asks again.
    let known: Promise<string | null> | undefined;
    /** Whoever started the thread, whose own store keeps what the agent saves by itself. */
    const starter = async () => {
      known ??= thread.info().then((info) => info.createdBy);
      return known.catch((error) => {
        known = undefined;
        throw error;
      });
    };

    /**
     * The stored skills a thread is offered: the ones kept for its owner, and everyone's.
     * Where both have a name it is the owner's that is meant.
     */
    const stored = async (): Promise<{
      mine: SkillSummary[];
      shared: SkillSummary[];
    }> => {
      const person = await starter();
      const [shared, kept] = await Promise.all([
        bb.call(skills.list, {}),
        person === null ? undefined : bb.call(skills.list, { scope: "person" }),
      ]);
      // Every store is shipped the same skills: only what was written or installed for the
      // person is theirs to bring along.
      const mine = (kept?.skills ?? []).filter(
        (skill) => skill.source !== "bundled",
      );
      const names = new Set(mine.map((skill) => skill.name));
      return {
        mine,
        shared: shared.skills.filter((skill) => !names.has(skill.name)),
      };
    };

    /** One stored skill by name: the owner's own where they have one, or everyone's. */
    const get = async (
      name: string,
    ): Promise<{ skill: SkillDetail; mine: boolean }> => {
      if ((await starter()) !== null) {
        try {
          const skill = await bb.call(skills.get, { scope: "person", name });
          if (skill.source !== "bundled") return { skill, mine: true };
        } catch (error) {
          if (!(error instanceof OpError) || error.code !== "not_found")
            throw error;
        }
      }
      return { skill: await bb.call(skills.get, { name }), mine: false };
    };

    /**
     * Where the agent saves by itself: the own store of whoever started the thread, so the
     * others never see it.
     */
    const keep = async (): Promise<{ scope: "person" }> => {
      const person = await starter();
      const info = await thread.info();
      if (person === null) {
        throw new SkillError(
          `No person started this thread, so there is nobody to keep a skill for. ${
            info.parentId === null
              ? 'Use scope "workspace", which asks the owner.'
              : "Put what you learned in your answer."
          }`,
        );
      }
      return { scope: "person" };
    };

    /** Where a change goes: where `keep` says, or, for everyone, to the owner. */
    const place = async (
      scope: SkillScope | undefined,
    ): Promise<{ scope: "person" } | "ask"> => {
      if (scope !== "workspace") return keep();
      if ((await thread.info()).parentId !== null) {
        throw new SkillError(
          "A thread started by another thread cannot ask for a skill of the workspace: there is nobody here to answer. Put what you learned in your answer.",
        );
      }
      return "ask";
    };

    type Where = Awaited<ReturnType<typeof current>>;
    /** The machine the thread is working on, or none. Skills are still readable without one. */
    const current = async () => {
      try {
        return await bb.call(machines.current, { threadId });
      } catch {
        return { machine: null, cwd: null, home: null };
      }
    };
    /** Whether a skill is of use where the thread is working. */
    const usable = (skill: SkillSummary, where: Where) =>
      skill.needsRealPrograms !== true || where.machine?.realPrograms === true;

    // The prompt is built before every model request: what was read is kept a few seconds. It
    // is only a saving, so it is fine that it is lost when the thread is unloaded.
    let read: { at: number; skills: SkillSummary[] } | undefined;
    const forPrompt = async (): Promise<SkillSummary[] | undefined> => {
      if (read !== undefined && bb.now() - read.at < FRESH_MS)
        return read.skills;
      try {
        const { mine, shared } = await stored();
        read = { at: bb.now(), skills: [...mine, ...shared] };
      } catch (error) {
        bb.log.warn("Skills could not be read", { reason: reason(error) });
      }
      // What was last known is better than a prompt that changes when the workspace is slow.
      return read?.skills;
    };
    const stale = () => void (read = undefined);

    /**
     * The skills of the directory the thread is working in: `.agents/skills/<name>/SKILL.md`
     * there and in each directory above it up to the repository's top, the nearest first. One
     * command lists them and prints the start of each, where its name and description are.
     */
    const found = new Map<string, { at: number; skills: SkillSummary[] }>();
    const repository = async (where: Where): Promise<SkillSummary[]> => {
      const { machine, cwd, home } = where;
      // A thread that was not put in a directory is at the machine's home, which is no
      // project: asking there would start a machine for a thread that may never use one.
      if (machine === null || cwd === null || cwd === home) return [];
      const key = `${machine.id}\n${cwd}`;
      const had = found.get(key);
      if (had !== undefined && bb.now() - had.at < FRESH_MS) return had.skills;
      const command = [
        // Outside a repository only the directory itself is looked in: its parents are not
        // the project's.
        'top="$PWD"; d="$PWD"',
        'while [ "$d" != / ]; do if [ -e "$d/.git" ]; then top="$d"; break; fi; d=$(dirname "$d"); done',
        'd="$PWD"',
        "while :; do",
        '  for f in "$d"/.agents/skills/*/SKILL.md; do',
        `    if [ -f "$f" ]; then printf '\\n@@skill %s\\n' "$f"; head -c ${FRONTMATTER_BYTES} "$f"; fi`,
        "  done",
        '  if [ "$d" = "$top" ] || [ "$d" = / ]; then break; fi',
        '  d=$(dirname "$d")',
        "done",
      ].join("\n");
      const listed: SkillSummary[] = [];
      try {
        const ran = await bb.call(machines.exec, {
          threadId,
          command,
          cwd,
          timeoutMs: 10_000,
        });
        const seen = new Set<string>();
        for (const chunk of ran.exitCode === 0
          ? ran.output.split("\n@@skill ").slice(1)
          : []) {
          const end = chunk.indexOf("\n");
          const file = (end === -1 ? chunk : chunk.slice(0, end)).trim();
          const directory = file.slice(0, -`/${SKILL_FILE}`.length);
          // Where loaded skills are copied to on this machine is not a repository's folder.
          if (home !== null && directory.startsWith(`${home}/.agents/skills/`))
            continue;
          const front = parseFrontmatter(
            end === -1 ? "" : chunk.slice(end + 1),
          );
          const name = front.name ?? directory.split("/").at(-1) ?? "";
          const description = front.description?.trim() ?? "";
          if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || description === "")
            continue;
          if (seen.has(name) || listed.length >= MAX_REPOSITORY_SKILLS)
            continue;
          seen.add(name);
          listed.push({
            name,
            description: description.slice(0, 1024),
            source: "repository",
            origin: null,
            enabled: true,
            updatedAt: 0,
            files: [SKILL_FILE],
            directory,
          });
        }
      } catch (error) {
        // A machine that is away or cannot run this has no skills to offer; the prompt goes on.
        bb.log.warn("A directory's skills could not be listed", {
          cwd,
          reason: reason(error),
        });
      }
      listed.sort(byName);
      // Only the directories a thread worked in lately are kept.
      if (found.size > 20) found.clear();
      found.set(key, { at: bb.now(), skills: listed });
      return listed;
    };

    /**
     * Copy a skill's files to where the agent is working, so scripts it refers to can be run:
     * into its own folder on the machine. Does nothing where there is none.
     */
    const materialize = async (
      skill: SkillDetail,
      where: Where,
    ): Promise<string | undefined> => {
      const { machine, home } = where;
      if (machine === null || home === null || machine.readOnly)
        return undefined;
      const directory = `${home}/.agents/skills/${skill.name}`;
      try {
        const folders = new Set(
          Object.keys(skill.contents).map((path) =>
            [directory, ...path.split("/").slice(0, -1)].join("/"),
          ),
        );
        const made = await bb.call(machines.exec, {
          threadId,
          command: `mkdir -p ${[...folders].map(quote).join(" ")}`,
          timeoutMs: 10_000,
        });
        if (made.exitCode !== 0) return undefined;
        for (const [path, text] of Object.entries(skill.contents)) {
          await bb.call(machines.writeFile, {
            threadId,
            path: `${directory}/${path}`,
            text,
          });
        }
        return directory;
      } catch {
        // A machine that cannot be written to still lets the skill be read.
        return undefined;
      }
    };

    const reply = (text: string, isError = false) => ({
      isError,
      output: [{ type: "text" as const, text }],
    });

    /** Load a repository's skill: it is read where it is, and nothing is copied. */
    const viewRepository = async (skill: SkillSummary, path: string) => {
      validateSkillPath(path);
      const directory = skill.directory!;
      const { text } = await bb.call(machines.readFile, {
        threadId,
        path: `${directory}/${path}`,
      });
      if (text === null)
        return reply(
          `"${skill.name}" has no file ${path} in ${directory}.`,
          true,
        );
      const others = await bb
        .call(machines.exec, {
          threadId,
          command: `cd ${quote(directory)} && find . -type f -not -path './node_modules/*' | head -n 50`,
          timeoutMs: 10_000,
        })
        .then((ran) =>
          ran.exitCode === 0
            ? ran.output
                .split("\n")
                .map((line) => line.trim().replace(/^\.\//, ""))
                .filter((file) => file !== "" && file !== path)
                .sort()
            : [],
        )
        .catch(() => []);
      const notes = [
        others.length > 0
          ? `Other files in this skill: ${others.join(", ")}.`
          : "",
        `This skill is part of the repository: its folder is ${directory} on the machine you are working on.`,
      ].filter(Boolean);
      return reply(`${text}\n\n[${notes.join(" ")}]`);
    };

    /**
     * Ask the owner to make a skill everyone's. The request keeps the skill as it is now:
     * what is approved is what was shown, whatever the agent writes afterwards.
     */
    const propose = async (
      wanted:
        | {
            action: "save";
            skill: string;
            files: Readonly<Record<string, string>>;
          }
        | { action: "install"; url: string },
    ) => {
      let data: SkillRequestData;
      if (wanted.action === "save") {
        const { skill, files } = wanted;
        const description = validateSkill(skill, files);
        const total = Object.values(files).reduce(
          (sum, content) => sum + bytes(content),
          0,
        );
        if (total > MAX_SKILL_TOTAL_BYTES) {
          throw new SkillError(
            `The skill's files are ${total} bytes together; the limit is ${MAX_SKILL_TOTAL_BYTES}.`,
          );
        }
        const has = (await bb.call(skills.list, {})).skills;
        data = {
          action: "save",
          skill,
          description,
          replaces: has.some((one) => one.name === skill),
          files: Object.keys(files).sort(),
          content: (files[SKILL_FILE] ?? "").slice(0, SHOWN_CHARS),
        };
      } else {
        data = {
          action: "install",
          skill: "",
          description: "",
          url: wanted.url,
          replaces: false,
          files: [],
          content: "",
        };
      }
      const now = bb.now();
      // Made out here: the change below may run more than once.
      const newId = `s${crypto.randomUUID().slice(0, 8)}`;
      // The files first: a request always has what it would save.
      await thread
        .doc(askedFilesDoc(newId))
        .update(
          (state) =>
            void (state.files =
              wanted.action === "save" ? { ...wanted.files } : {}),
        );
      const replaced = await asked.update((state) => {
        const same = Object.entries(state.requests)
          .filter(
            ([, one]) =>
              one.action === data.action &&
              one.skill === data.skill &&
              one.url === data.url,
          )
          .map(([id]) => id);
        if (Object.keys(state.requests).length - same.length >= MAX_OPEN)
          return undefined;
        // Asked again, it is another request: what the owner is reading is not changed under them.
        for (const id of same) delete state.requests[id];
        state.closed = [...(state.closed ?? []), ...same].slice(-MAX_CLOSED);
        state.requests[newId] = { ...data, createdAt: now };
        return same;
      });
      for (const id of replaced ?? [newId]) {
        await thread
          .doc(askedFilesDoc(id))
          .update((state) => void (state.files = {}));
      }
      if (replaced === undefined) {
        return reply(
          `There are already ${MAX_OPEN} skills waiting for the owner's answer in this thread. Do not ask for more until they are answered.`,
          true,
        );
      }
      return reply(
        `Asked. The owner has to answer before ${
          data.action === "install"
            ? "it is installed for"
            : `"${data.skill}" is a skill of`
        } the workspace, and nothing is changed until one does. Say in a sentence what you asked, and carry on with what does not depend on it: the answer will reach you as a message. Do not ask again.`,
      );
    };

    const subject = (request: SkillRequestData) =>
      request.action === "install"
        ? `the skill at ${request.url}`
        : `"${request.skill}"`;

    const pending = async (): Promise<PendingRequest[]> =>
      Object.entries((await asked.get()).requests)
        .map(([id, { createdAt, ...data }]): PendingRequest => ({
          id,
          plugin: "skills",
          kind: "skill-approval",
          title:
            data.action === "install"
              ? `Install the skill at ${data.url} for the workspace?`
              : data.replaces
                ? `Change the workspace's skill "${data.skill}"?`
                : `Make "${data.skill}" a skill of the workspace?`,
          detail: [
            data.description,
            "The agent asked for this. Every thread of the workspace would be offered the skill, and would follow it. The owner has to answer.",
          ]
            .filter(Boolean)
            .join("\n\n"),
          data,
          actions: [
            { id: "approve", label: "Approve", tone: "primary" },
            { id: "decline", label: "Decline" },
          ],
          answer: skills.answer.name,
          createdAt,
        }))
        .sort((a, b) => a.createdAt - b.createdAt);

    bb.add(threadHost.requests, {
      id: "skills",
      list: pending,
      watch: async (listener) => (await asked.watch?.(listener)) ?? (() => {}),
    });

    /**
     * Take the thread creator's answer. Only the server's owner says yes: the skill is written as
     * them, who could have written it there themselves (the agent's own calls are refused where
     * the skills are kept). A member declines what their own thread asked.
     */
    bb.implement(skills.answer, async ({ requestId, action }, { caller }) => {
      // What everyone is offered always asks a person, and never the agent.
      if (caller.door === "agent" || caller.user === null) {
        deny("Only a person can answer this. The owner has to answer.");
      }
      if (action === "approve" && caller.role !== "owner") {
        throw new OpError(
          "forbidden",
          "Only the owner can make a skill everyone's.",
        );
      }
      const open = await asked.get();
      const request = own(open.requests, requestId);
      if (request === undefined) {
        if ((open.closed ?? []).includes(requestId)) {
          fail("conflict", "That request is no longer open.");
        }
        return fail("not_found", "There is no such request in this thread.");
      }
      const kept = thread.doc(askedFilesDoc(requestId));
      let what = subject(request);
      if (action === "approve") {
        if (request.action === "install") {
          what = `"${(await bb.call(skills.install, { url: request.url ?? "" })).name}"`;
        } else {
          const { files } = await kept.get();
          await bb.call(skills.save, {
            name: request.skill,
            files: { ...files },
          });
        }
        stale();
      }
      await asked.update((state) => {
        if (own(state.requests, requestId) === undefined) return;
        delete state.requests[requestId];
        state.closed = [...(state.closed ?? []), requestId].slice(-MAX_CLOSED);
      });
      await kept.update((state) => void (state.files = {}));
      const who = (await bb.person(caller.user!))?.name ?? "The owner";
      const data: Answered = { by: who, what, approved: action === "approve" };
      await thread.report({
        kind: ANSWERED,
        data,
        note:
          action === "approve"
            ? `${who} approved your request: ${what} is a skill of the workspace now, and every thread of it is offered it.`
            : `${who} declined your request to make ${what} a skill of the workspace. Do not ask again. You can still keep it for the person whose thread this is, by saving it without scope.`,
        key: requestId,
      });
      return { ok: true as const };
    });

    bb.agent.extend({
      sections: [
        section("skills", async () => {
          const where = await current();
          const [stored, carried] = await Promise.all([
            forPrompt(),
            repository(where),
          ]);
          // A repository's skill is the one meant where both have the name: it is nearer the work.
          const names = new Set(carried.map((skill) => skill.name));
          const offered = [
            ...carried,
            ...(stored ?? []).filter(
              (skill) =>
                skill.enabled && !names.has(skill.name) && usable(skill, where),
            ),
          ].sort(byName);
          return skillsText(offered, stored !== undefined);
        }),
      ],
      tools: [
        defineTool({
          name: "skill",
          // Described to the model only once it loads it (`load_tools`).
          deferred: true,
          description:
            'Load and manage skills. "view" loads a skill (or one of its files, with `path`) so you can follow it. "create" saves a new skill from `name`, `description` and `content` (the instructions, in Markdown). "write_file" adds or replaces a file in a skill; "patch" replaces `old_text` with `new_text` in one; "remove_file" and "delete" remove things. "list" shows every skill. "install" fetches a skill from a `url` the user gave you. What you save is kept for the person whose thread this is, and goes with every thread they start. With `scope` "workspace" it is for everyone in the workspace instead, which you can only ask for: the owner has to answer, and nothing is changed until one does. A skill in the repository\'s .agents/skills folder is changed by editing its files there.',
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("view"),
              Type.Literal("list"),
              Type.Literal("create"),
              Type.Literal("write_file"),
              Type.Literal("patch"),
              Type.Literal("remove_file"),
              Type.Literal("delete"),
              Type.Literal("install"),
            ]),
            name: Type.Optional(
              Type.String({
                description: "Skill name: lowercase letters, digits, hyphens",
              }),
            ),
            description: Type.Optional(
              Type.String({
                description: "When to use the skill, in one or two sentences",
              }),
            ),
            content: Type.Optional(Type.String()),
            path: Type.Optional(
              Type.String({
                description: `A file inside the skill. Default ${SKILL_FILE}`,
              }),
            ),
            old_text: Type.Optional(Type.String()),
            new_text: Type.Optional(Type.String()),
            url: Type.Optional(Type.String()),
            scope: Type.Optional(
              Type.Union([Type.Literal("person"), Type.Literal("workspace")], {
                description:
                  '"person" (the default): kept for whoever started this thread. "workspace": for everyone in the workspace, once the owner says yes.',
              }),
            ),
          }),
          execute: async (args) => {
            const need = <K extends keyof typeof args>(
              key: K,
            ): NonNullable<(typeof args)[K]> => {
              const value = args[key];
              if (value === undefined || value === "") {
                throw new SkillError(`"${args.action}" needs ${String(key)}.`);
              }
              return value as NonNullable<(typeof args)[K]>;
            };
            try {
              switch (args.action) {
                case "list": {
                  const where = await current();
                  const carried = await repository(where);
                  const { mine, shared } = await stored();
                  const kept = new Set(mine);
                  const all = [...carried, ...mine, ...shared].sort(byName);
                  if (all.length === 0) return reply("No skills.");
                  const note = (skill: SkillSummary) =>
                    skill.source === "repository"
                      ? ` (in this repository, ${skill.directory})`
                      : !skill.enabled
                        ? " (disabled)"
                        : !usable(skill, where)
                          ? " (needs a machine with real programs)"
                          : kept.has(skill)
                            ? " (kept for this thread's owner)"
                            : "";
                  return reply(
                    all
                      .map(
                        (skill) =>
                          `${skill.name}${note(skill)}: ${skill.description}`,
                      )
                      .join("\n"),
                  );
                }
                case "view": {
                  const name = need("name");
                  const path = args.path ?? SKILL_FILE;
                  const where = await current();
                  const carried = (await repository(where)).find(
                    (one) => one.name === name,
                  );
                  if (carried !== undefined)
                    return await viewRepository(carried, path);
                  const { skill } = await get(name);
                  if (!skill.enabled) {
                    return reply(
                      `The skill "${name}" is switched off in this workspace.`,
                      true,
                    );
                  }
                  if (!usable(skill, where)) {
                    return reply(
                      `The skill "${name}" needs a machine with real programs, and this thread is not working on one.`,
                      true,
                    );
                  }
                  const content = own(skill.contents, path);
                  if (content === undefined) {
                    return reply(
                      `"${skill.name}" has no file ${path}. Its files: ${skill.files.join(", ")}`,
                      true,
                    );
                  }
                  const directory = await materialize(skill, where);
                  const others = skill.files.filter((file) => file !== path);
                  const notes = [
                    others.length > 0
                      ? `Other files in this skill: ${others.join(", ")}.`
                      : "",
                    directory !== undefined && skill.files.length > 1
                      ? `Its files are in ${directory} on the machine you are working on.`
                      : "",
                  ].filter(Boolean);
                  return reply(
                    notes.length > 0
                      ? `${content}\n\n[${notes.join(" ")}]`
                      : content,
                  );
                }
                case "create": {
                  const name = need("name");
                  validateSkillName(name);
                  const body = parseFrontmatter(need("content")).body;
                  const files = {
                    [SKILL_FILE]: renderSkill(
                      name,
                      need("description").trim(),
                      body,
                    ),
                  };
                  const to = await place(args.scope);
                  if (to === "ask") {
                    const has = (await bb.call(skills.list, {})).skills;
                    if (has.some((one) => one.name === name)) {
                      return reply(
                        `The workspace already has a skill named "${name}". Use write_file or patch with scope "workspace" to ask for a change to it.`,
                        true,
                      );
                    }
                    return await propose({
                      action: "save",
                      skill: name,
                      files,
                    });
                  }
                  try {
                    const saved = await bb.call(skills.save, {
                      ...to,
                      name,
                      files,
                      create: true,
                    });
                    stale();
                    return reply(
                      `Saved skill "${saved.name}". It is kept for the person whose thread this is; scope "workspace" asks the owner to make it everyone's.`,
                    );
                  } catch (error) {
                    if (
                      !(error instanceof OpError) ||
                      error.code !== "conflict"
                    )
                      throw error;
                    return reply(
                      `A skill named "${name}" already exists. Use write_file or patch to change it.`,
                      true,
                    );
                  }
                }
                case "write_file":
                case "patch":
                case "remove_file": {
                  const { skill, mine } = await get(need("name"));
                  const path = args.path ?? SKILL_FILE;
                  const files = { ...skill.contents };
                  if (args.action === "remove_file") {
                    if (path === SKILL_FILE)
                      return reply(
                        `A skill cannot lose its ${SKILL_FILE}; delete the skill instead.`,
                        true,
                      );
                    if (own(files, path) === undefined)
                      return reply(
                        `"${skill.name}" has no file ${path}.`,
                        true,
                      );
                    delete files[path];
                  } else if (args.action === "write_file") {
                    const content = need("content");
                    validateSkillFile(path, content);
                    files[path] = content;
                  } else {
                    const now = own(files, path);
                    if (now === undefined)
                      return reply(
                        `"${skill.name}" has no file ${path}.`,
                        true,
                      );
                    const oldText = need("old_text");
                    const count = now.split(oldText).length - 1;
                    if (count !== 1) {
                      return reply(
                        count === 0
                          ? "old_text was not found in the file."
                          : `old_text appears ${count} times; include more of the surrounding text.`,
                        true,
                      );
                    }
                    files[path] = now.replace(
                      oldText,
                      () => args.new_text ?? "",
                    );
                  }
                  const to = await place(args.scope);
                  if (to === "ask") {
                    return await propose({
                      action: "save",
                      skill: skill.name,
                      files,
                    });
                  }
                  const saved = await bb.call(skills.save, {
                    ...to,
                    name: skill.name,
                    files,
                  });
                  stale();
                  return reply(
                    mine
                      ? `Updated skill "${saved.name}".`
                      : `Updated skill "${saved.name}" as a copy kept for the person whose thread this is. Everyone's is as it was: scope "workspace" asks the owner to change that one.`,
                  );
                }
                case "delete": {
                  const name = need("name");
                  const to = await keep();
                  // Only what is kept for the thread's owner is the agent's to take away.
                  if (!(await get(name)).mine) {
                    return reply(
                      `"${name}" is a skill of the workspace, which the owner removes.`,
                      true,
                    );
                  }
                  await bb.call(skills.remove, { ...to, name });
                  stale();
                  return reply(`Deleted skill "${name}".`);
                }
                case "install": {
                  const url = need("url");
                  const to = await place(args.scope);
                  if (to === "ask")
                    return await propose({
                      action: "install",
                      url: url.trim(),
                    });
                  const installed = await bb.call(skills.install, {
                    ...to,
                    url,
                  });
                  stale();
                  return reply(
                    `Installed skill "${installed.name}": ${installed.description}`,
                  );
                }
              }
            } catch (error) {
              // What the workspace refused, and why, is the agent's to read and act on.
              if (error instanceof SkillError || error instanceof OpError) {
                const carried =
                  error instanceof OpError &&
                  error.code === "not_found" &&
                  args.name !== undefined
                    ? (await repository(await current())).find(
                        (one) => one.name === args.name,
                      )
                    : undefined;
                return reply(
                  carried === undefined
                    ? error.message
                    : `"${carried.name}" is a skill of the repository: change it by editing the files in ${carried.directory}.`,
                  true,
                );
              }
              throw error;
            }
          },
        }),
      ],
    });
  },
});
