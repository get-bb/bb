import {
  definePlugin,
  fail,
  OpError,
  type ServerApi,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import {
  GenerationTask,
  hook,
  section,
  ToolTask,
} from "@bb-box/agents-plugin/agent";
import type { Json, Resource } from "@bb-box/agents-protocol";
import { commands } from "../commands/contract.ts";
import { machines } from "../machines/contract.ts";
import { savedAgain, savedIn } from "../machines/saved.ts";
import { memory } from "../memory/contract.ts";
import { resources } from "../resources/contract.ts";
import { github } from "../github/contract.ts";
import { git, type GitData } from "./contract.ts";
import {
  basename,
  diffScript,
  fileAtScript,
  dirname,
  inspectScript,
  isAddress,
  nameOfAddress,
  parseInspection,
  parseRemoval,
  q,
  type Removal,
  removeScript,
  resolvePath,
  slug,
} from "./shell.ts";
import { implementWorktreeIndex } from "./worktrees.ts";

/** A patch longer than this is cut: the app shows a diff, it does not store a repository. */
const MAX_PATCH_BYTES = 400_000;
/** The most of one file `fileAt` answers with. */
const MAX_FILE_BYTES = 200_000;
const QUICK_MS = 5_000;
const GIT_MS = 60_000;
/** Cloning, fetching and a setup command wait on a network and a package manager. */
const SLOW_MS = 10 * 60_000;

const GIT_KINDS = ["worktree", "repository"];
const isGit = (resource: Resource) => GIT_KINDS.includes(resource.kind);

function dataOf(resource: Resource): GitData | null {
  const data = resource.data as Partial<GitData> | null;
  if (data === null || typeof data !== "object") return null;
  if (typeof data.machine !== "string" || typeof data.path !== "string")
    return null;
  return data as GitData;
}

/** The end of what a command printed, which is where it says what went wrong. */
const tail = (output: string, max = 1_500) =>
  output.trim().length > max ? `…${output.trim().slice(-max)}` : output.trim();

type WorkingIn = {
  repository: string;
  machine: string;
  path: string;
  branch: string;
  base: string;
};

/**
 * Git: where a thread's work on a repository happens and what people see of it. The agent
 * starts work with the `worktree` tool, which puts a worktree on the thread's list; the list's
 * `worktree` and `repository` kinds say what changed; and a repository a tool touches without
 * anyone having said so is put on the list too, so no change is one nobody can see a diff for.
 * There is nothing of ours on a machine: all of it is `git` run through the machines plugin.
 */
export const gitPlugin = definePlugin({
  manifest: {
    id: "git",
    name: "Git",
    description:
      "Worktrees for threads, and the state, diff and commits of what they change.",
  },
  contracts: [git],
  server(bb: ServerApi) {
    bb.add(timeline.row, {
      kind: "git.working-in",
      render(data) {
        const { repository, machine, branch, base, path } = data as WorkingIn;
        return {
          title: `Working in ${repository} on ${machine}, in a new worktree`,
          detail: branch,
          status: "done" as const,
          fields: [
            { label: "Branch", value: branch },
            { label: "Base", value: base },
            { label: "Path", value: path },
          ],
        };
      },
    });

    const thread = bb.thread;
    const threadId = thread?.id ?? "";

    const exec = (
      machine: string,
      cwd: string,
      command: string,
      timeoutMs = GIT_MS,
    ) => bb.call(machines.exec, { threadId, machine, cwd, command, timeoutMs });

    /** Whether a resource's work is on this computer: by its id, or by its name in one without. */
    const isOn = (data: GitData, machine: { id: string; name: string }) =>
      savedIn([machine], { id: data.machineId, name: data.machine }) !==
      undefined;
    const detailOf = (kind: string, data: GitData) =>
      `${kind === "worktree" ? (data.branch ?? data.path) : data.path} on ${data.machine}`;

    /**
     * A resource's work as it is now: on the computer with its id, under the name that computer
     * has now, saved again where that changed (`machines.find`, as everything saved about a
     * computer is). A computer the thread can no longer use fails `unavailable`, in words.
     */
    const located = async (
      resource: Resource,
      data: GitData,
      context = { threadId },
    ): Promise<GitData> => {
      const saved = { id: data.machineId, name: data.machine };
      const machine = await bb.call(machines.find, {
        ...context,
        computer: saved,
      });
      if (!savedAgain(saved, machine)) return data;
      const now = { ...data, machineId: machine.id, machine: machine.name };
      await bb.call(resources.update, {
        ...context,
        resourceId: resource.id,
        data: now,
        detail: detailOf(resource.kind, now),
      });
      return now;
    };

    /** Run something that has to work, and say what it printed when it does not. */
    const must = async (
      what: string,
      machine: string,
      cwd: string,
      command: string,
      timeoutMs = GIT_MS,
    ): Promise<string> => {
      const outcome = await exec(machine, cwd, command, timeoutMs);
      if (outcome.exitCode !== 0) {
        const why = outcome.timedOut
          ? "it took too long"
          : tail(outcome.output) || "no output";
        fail("conflict", `${what} failed: ${why}`);
      }
      return outcome.output.trim();
    };

    /**
     * Look at a working directory. The script changes directory itself, from a place that is
     * always there, so a worktree that was deleted is "missing" and not a failed call.
     */
    const inspect = async (data: GitData, files: boolean, wake = true) => {
      const script = `cd ${q(data.path)} 2>/dev/null || { echo "missing=1"; exit 0; }\n${inspectScript(data.base, files)}`;
      const outcome = await bb.call(machines.exec, {
        threadId,
        machine: data.machine,
        cwd: "/",
        command: script,
        timeoutMs: GIT_MS,
        wake,
      });
      return parseInspection(outcome.output);
    };

    const derive = async (
      resource: Resource,
      context: { threadId: string },
    ): Promise<Json | undefined> => {
      const data = dataOf(resource);
      if (data === null) return undefined;
      try {
        // Keeping the list fresh is no reason to start a sandbox that was stopped.
        const here = await located(resource, data, {
          threadId: context.threadId,
        });
        return (await inspect(here, false, false)).state as unknown as Json;
      } catch (error) {
        if (error instanceof OpError && error.code === "unavailable")
          return undefined;
        throw error;
      }
    };

    /**
     * Take an owned worktree off its machine, where nothing in it would be lost: one with
     * changes that are not committed is kept, and so is its branch when it has commits the base
     * lacks. See `removeScript` for every check.
     */
    /** Remove a worktree the thread made, where nothing in it would be lost: where it was. */
    const removeWorktree = async (
      resource: Resource,
    ): Promise<{ removal: Removal; data: GitData }> => {
      const written = dataOf(resource);
      if (
        resource.kind !== "worktree" ||
        resource.ownership !== "owned" ||
        !written?.repository
      ) {
        fail("invalid", "Only a worktree this thread made can be removed");
      }
      const data = await located(resource, written);
      const outcome = await exec(data.machine, "/", removeScript(data), GIT_MS);
      const removal: Removal = outcome.timedOut
        ? { outcome: "failed", reason: "it took too long", branchKept: true }
        : parseRemoval(outcome.output);
      return { removal, data };
    };
    const removalMessage = (data: GitData, removal: Removal): string =>
      removal.outcome === "removed"
        ? `Removed the worktree at ${data.path}.${
            data.branch !== undefined && removal.branchKept
              ? ` Its branch ${data.branch} was kept.`
              : ""
          }`
        : `Kept the worktree at ${data.path}: ${removal.reason}.`;

    /**
     * A thread left standing in a directory that is gone would fail every call after this:
     * it steps back to the machine's home.
     */
    const stepOut = async (
      resource: Resource,
      context: { threadId: string },
    ) => {
      const data = dataOf(resource)!;
      const current = await bb.call(machines.current, context);
      if (current.machine === null || !isOn(data, current.machine)) return;
      if (!current.cwd?.startsWith(data.path)) return;
      await bb.call(machines.setCurrent, {
        ...context,
        machine: current.machine.name,
      });
    };

    /** Tell the server's index that a worktree is gone, where it was. Never a reason to fail. */
    const forget = async (data: GitData) => {
      if (thread === null || data.machineId === undefined) return;
      await bb
        .call(git.forgetWorktree, {
          threadId,
          worktree: { machineId: data.machineId, path: data.path },
        })
        .catch((error) =>
          bb.log.warn("git: the index was not told", { reason: String(error) }),
        );
    };

    bb.add(resources.kind, {
      kind: "worktree",
      label: "Git worktree",
      derive,
      actions: [
        // Both are the GitHub plugin's, done as the person the thread belongs to.
        { id: "push", label: "Push" },
        { id: "pull-request", label: "Open pull request" },
        {
          id: "remove",
          label: "Remove worktree",
          confirm:
            "Remove this worktree? One with uncommitted changes is kept, and so is a branch with commits.",
        },
      ],
      async act(resource, action, context) {
        if (action === "push") {
          return (
            await bb.call(github.push, { ...context, resourceId: resource.id })
          ).message;
        }
        if (action === "pull-request") {
          const opened = await bb.call(github.openPullRequest, {
            ...context,
            resourceId: resource.id,
          });
          return opened.message;
        }
        if (action !== "remove") return;
        const { removal, data } = await removeWorktree(resource);
        const message = removalMessage(data, removal);
        if (removal.outcome !== "removed") fail("conflict", message);
        await forget(data);
        await stepOut(resource, context);
        await bb.call(resources.untrack, {
          ...context,
          resourceId: resource.id,
        });
        return message;
      },
      async cleanup(resource, context) {
        // What the thread only found is somebody's own, and is left as it is.
        if (resource.ownership !== "owned") return;
        const { removal, data } = await removeWorktree(resource);
        // Kept or failed, it stays on the list, and the reason is what the person sees.
        if (removal.outcome !== "removed") fail("conflict", removal.reason);
        await forget(data);
        await stepOut(resource, context);
      },
    });
    bb.add(resources.kind, {
      kind: "repository",
      label: "Git repository",
      derive,
    });

    implementWorktreeIndex(bb);

    if (bb.realm !== "thread" || thread === null) return;

    const tracked = async (): Promise<Resource[]> =>
      (await bb.call(resources.list, { threadId })).resources.filter(isGit);

    // A thread that is deleted takes the worktrees it made with it, before its list is gone and
    // nothing could find them again: each one only where nothing in it would be lost. Never a
    // reason for the delete to fail.
    bb.on(threads.destroy, async (_input, next) => {
      try {
        const owned = (await tracked()).filter(
          (one) => one.kind === "worktree" && one.ownership === "owned",
        );
        const kept: { machineId?: string; machine: string; path: string }[] =
          [];
        await Promise.all(
          owned.map(async (resource) => {
            const { removal, data } = await removeWorktree(resource).catch(
              (error) => ({
                removal: {
                  outcome: "failed",
                  reason: String(error),
                  branchKept: true,
                } as Removal,
                data: dataOf(resource)!,
              }),
            );
            if (removal.outcome === "removed") return forget(data);
            kept.push({
              ...(data.machineId === undefined
                ? {}
                : { machineId: data.machineId }),
              machine: data.machine,
              path: data.path,
            });
            bb.log.info("git: a deleted thread's worktree was kept", {
              path: data.path,
              reason: removal.reason,
            });
          }),
        );
        // The index keeps the rest, as a deleted thread's; any it made and took off its list
        // before, a person kept.
        await bb.call(git.forgetWorktree, { threadId, tracked: kept });
      } catch (error) {
        bb.log.warn("git: a deleted thread's worktrees were not looked at", {
          reason: String(error),
        });
      }
      return next();
    });

    /**
     * The places memory holds for a repository work is starting in: those whose path or clone
     * address this is, on this machine, in the shared memory and in that of whoever started the
     * thread. Each is marked as used, so that it counts as recent and stays in the prompt, and
     * the first with a setup command gives the setup. A private thread reads the shared memory
     * and marks nothing in it, since everyone reads that. Never a reason to fail: a
     * deployment without memory, or one that cannot be read just now, has no setup to add.
     */
    const usePlaces = async (
      machine: { id: string; name: string },
      repository: string,
      given: string,
    ): Promise<string | undefined> => {
      const same = (text: string) =>
        text
          .trim()
          .replace(/^file:\/\//, "")
          .replace(/(\.git)?\/*$/, "");
      let setup: string | undefined;
      try {
        const info = await thread.info();
        const scopes =
          info.createdBy === null
            ? ["workspace" as const]
            : (["workspace", "person"] as const);
        for (const scope of scopes) {
          try {
            const { places } = await bb.call(memory.read, { scope });
            // A place's machine is matched by its id (by its name in one saved without).
            const on = (one: (typeof places)[number]) =>
              one.machine === undefined
                ? null
                : { id: one.machineId, name: one.machine };
            const matching = places.filter((one) => {
              const saved = on(one);
              return (
                (saved === null || savedIn([machine], saved) !== undefined) &&
                ((one.path !== undefined &&
                  same(one.path) === same(repository)) ||
                  (one.clone !== undefined && same(one.clone) === same(given)))
              );
            });
            setup ??= matching.find((one) => one.setup !== undefined)?.setup;
            if (info.private && scope === "workspace") continue;
            for (const one of matching) {
              const saved = on(one);
              // Saved again with the id, and the name it has now, where either was not so.
              if (saved !== null && savedAgain(saved, machine)) {
                await bb.call(memory.setPlace, {
                  scope,
                  name: one.name,
                  machine: machine.name,
                  machineId: machine.id,
                });
              }
              await bb.call(memory.usePlace, { scope, name: one.name });
            }
          } catch {
            // No memory to ask here, or none to write.
          }
        }
      } catch {
        // No thread to ask of.
      }
      return setup;
    };

    /**
     * Run a worktree's setup command: in the background where there is one, so the call that
     * made the worktree does not wait for an install. The commands plugin is what keeps a
     * command going past a call. Where it is switched off, or the machine is one that cannot
     * keep a command going, the command is run here and waited for, as it was before.
     */
    const startSetup = async (
      machine: string,
      path: string,
      command: string,
    ): Promise<
      | { outcome: "running"; job: string }
      | { outcome: "ended"; exitCode: number; output: string }
    > => {
      try {
        const started = await bb.call(commands.start, {
          threadId,
          machine,
          cwd: path,
          command,
          about: `the setup command of the worktree at ${path}`,
          lifeMs: SLOW_MS,
        });
        if (started.outcome === "running" && started.job !== undefined) {
          return { outcome: "running", job: started.job.id };
        }
        if (started.outcome === "ended") {
          return {
            outcome: "ended",
            exitCode: started.exitCode ?? 1,
            output: started.output ?? "",
          };
        }
      } catch (error) {
        // Nothing implements the operation: the commands plugin is not in this deployment.
        if (!(error instanceof OpError) || error.code !== "unimplemented")
          throw error;
      }
      const outcome = await exec(machine, path, command, SLOW_MS);
      return {
        outcome: "ended",
        exitCode: outcome.exitCode,
        output: outcome.output,
      };
    };

    const noGit = (machine: string) =>
      `The machine "${machine}" has no git and no other real programs, so there can be no worktree on it. Use a computer that has git: one of the person's own, or one shared with them, paired in the Machines app.`;

    /** The machine a call is for, where its home is, and where the thread is standing on it. */
    const where = async (name: string | undefined) => {
      const current = await bb.call(machines.current, { threadId });
      let machine = current.machine;
      let home = current.home;
      let cwd = current.cwd;
      const wanted = name?.trim().toLowerCase() ?? "";
      if (wanted !== "" && wanted !== machine?.name.toLowerCase()) {
        const { machines: usable } = await bb.call(machines.usable, {
          threadId,
        });
        const named = usable.find((one) => one.name.toLowerCase() === wanted);
        if (named === undefined) {
          const names = usable.map((one) => one.name).join(", ");
          fail(
            "unavailable",
            `There is no machine called "${name}". The machines: ${names}.`,
          );
        }
        machine = named!;
        home = cwd = null;
      }
      if (machine === null)
        fail(
          "unavailable",
          "This thread has no machine to work on: the person who started it has no computer here. They can pair one of their own in the Machines app, or have one shared with them; this thread then works on it.",
        );
      if (!machine!.realPrograms) fail("unavailable", noGit(machine!.name));
      // A machine the thread is not standing on runs a command in its home.
      home ??= await must(
        "Finding the machine's home",
        machine!.name,
        "/",
        "cd && pwd",
        QUICK_MS,
      );
      return {
        machine: machine!.name,
        machineId: machine!.id,
        home,
        cwd: cwd ?? home,
      };
    };

    const resourceOf = async (
      resourceId: string,
    ): Promise<{ resource: Resource; data: GitData }> => {
      const resource = (await tracked()).find((one) => one.id === resourceId);
      const data = resource === undefined ? null : dataOf(resource);
      if (resource === undefined || data === null) {
        return fail(
          "not_found",
          "That is not a worktree or repository on this thread's list",
        );
      }
      return { resource, data: await located(resource, data) };
    };

    /**
     * Tell the server's index of a worktree this thread made, which it keeps after the
     * thread is gone. Never a reason to fail.
     */
    const note = async (machineId: string, data: GitData) => {
      await thread
        .info()
        .then(({ createdBy }) =>
          bb.call(git.noteWorktree, {
            worktree: {
              machineId,
              machine: data.machine,
              path: data.path,
              repository: data.repository ?? null,
              branch: data.branch ?? null,
              base: data.base ?? null,
              threadId,
              createdBy,
              createdAt: bb.now(),
            },
          }),
        )
        .catch((error) =>
          bb.log.warn("git: the index was not told", { reason: String(error) }),
        );
    };
    /**
     * Once each time the thread is loaded: the worktrees it made before the index was kept are
     * written down too.
     */
    let noted = false;
    const noteOwned = async () => {
      if (noted) return;
      noted = true;
      const owned = (await tracked()).filter(
        (one) => one.kind === "worktree" && one.ownership === "owned",
      );
      if (owned.length === 0) return;
      const { machines: usable } = await bb.call(machines.usable, { threadId });
      for (const resource of owned) {
        const data = dataOf(resource);
        const machine =
          data === null ? undefined : usable.find((one) => isOn(data, one));
        if (data !== null && machine !== undefined)
          await note(machine.id, data);
      }
    };

    bb.implement(git.worktree, async (input) => {
      const { machine, machineId, home, cwd } = await where(input.machine);
      const has = async (command: string) =>
        (await exec(machine, "/", command)).exitCode === 0;
      const given = input.repository.trim();

      // 1. The clone. An address is cloned once, to the same place for every thread.
      let clone: string;
      if (isAddress(given)) {
        clone = `${home}/repos/${nameOfAddress(given)}`;
        if (await has(`[ -e ${q(`${clone}/.git`)} ]`)) {
          // Two addresses can end in the same name. Work in a clone of another repository
          // would be the wrong guess made silently, so it is refused instead.
          const same = (address: string) =>
            address.trim().replace(/(\.git)?\/*$/, "");
          const origin = await exec(
            machine,
            clone,
            "git remote get-url origin",
            QUICK_MS,
          );
          if (origin.exitCode !== 0 || same(origin.output) !== same(given)) {
            fail(
              "conflict",
              `${clone} on ${machine} is a clone of ${origin.output.trim() || "something else"}, not of ${given}. Give the path of the clone to use instead of an address.`,
            );
          }
        } else {
          // Cloned beside its place and moved there whole, so a clone that was cut short is
          // never mistaken for the repository.
          const partial = `${clone}.partial`;
          await must(
            `Cloning ${given}`,
            machine,
            "/",
            `mkdir -p ${q(`${home}/repos`)} && rm -rf ${q(partial)} && git clone ${q(given)} ${q(partial)} 2>&1 && mv ${q(partial)} ${q(clone)}`,
            SLOW_MS,
          );
        }
      } else {
        clone = resolvePath(cwd, given.replace(/^~(?=\/|$)/, home));
      }
      // The main working tree, even when the path given is one of its worktrees.
      const top = await exec(
        machine,
        "/",
        `cd ${q(clone)} 2>/dev/null && git rev-parse --path-format=absolute --git-common-dir --show-toplevel 2>/dev/null`,
        QUICK_MS,
      );
      const [common = "", toplevel = ""] = top.output.trim().split("\n");
      if (top.exitCode !== 0 || toplevel === "") {
        fail(
          "invalid",
          `There is no git repository at ${clone} on ${machine}. Give a path to one, or an address to clone from.`,
        );
      }
      const repository = common.endsWith("/.git") ? dirname(common) : toplevel;
      const name = basename(repository);

      // A worktree this thread already made of this repository is the one that is meant.
      const before = (await tracked()).find((one) => {
        const data = dataOf(one);
        return (
          one.kind === "worktree" &&
          one.ownership === "owned" &&
          data !== null &&
          isOn(data, { id: machineId, name: machine }) &&
          data.repository === repository &&
          (input.branch === undefined || data.branch === input.branch)
        );
      });
      const known = before === undefined ? null : dataOf(before);

      // 2. Fetch, so the base is what the remote has now. A remote that cannot be reached
      // (no network, no credentials) does not stop work on what is here.
      let fetched = true;
      if (
        known === null &&
        (await has(`git -C ${q(repository)} remote get-url origin`))
      ) {
        const fetch = `git -C ${q(repository)} fetch --quiet origin 2>&1`;
        fetched = (await exec(machine, "/", fetch, SLOW_MS)).exitCode === 0;
      }

      // 3. The base: what was asked for as the remote has it, else the default branch.
      const verify = (ref: string) =>
        has(
          `git -C ${q(repository)} rev-parse -q --verify ${q(`${ref}^{commit}`)}`,
        );
      let base = known?.base;
      if (base === undefined && input.base !== undefined) {
        const asked = input.base.trim();
        if (await verify(`origin/${asked}`)) base = `origin/${asked}`;
        else if (await verify(asked)) base = asked;
        else
          fail("invalid", `${name} has no branch or commit called "${asked}"`);
      }
      if (base === undefined) {
        const head = await exec(
          machine,
          repository,
          `git symbolic-ref --short -q refs/remotes/origin/HEAD || git symbolic-ref --short -q HEAD`,
          QUICK_MS,
        );
        base = head.output.trim().split("\n")[0] ?? "";
        if (base === "" || !(await verify(base))) {
          fail(
            "invalid",
            `${name} has no commit to start from yet. Say which base to use.`,
          );
        }
      }

      // 4. The branch and the worktree. Each is made only if it is not there.
      const info = await thread.info();
      const short = slug(threadId, 200)
        .replaceAll(/[^a-z0-9]/g, "")
        .slice(-6);
      const titled = slug(info.title, 32);
      const branch =
        known?.branch ??
        input.branch?.trim() ??
        `bb/${titled === "" ? "" : `${titled}-`}${short}`;
      const wanted =
        known?.path ?? `${home}/worktrees/${name}/${slug(branch, 80) || short}`;
      const created = !(await has(`[ -e ${q(`${wanted}/.git`)} ]`));
      if (created) {
        const add = (await verify(`refs/heads/${branch}`))
          ? `git worktree add ${q(wanted)} ${q(branch)}`
          : `git worktree add --no-track -b ${q(branch)} ${q(wanted)} ${q(base!)}`;
        await must(
          "Adding the worktree",
          machine,
          repository,
          `mkdir -p ${q(dirname(wanted))} && git worktree prune && ${add} 2>&1`,
        );
      }
      // As git names it, which is how a tool's directory is later matched to it.
      const path =
        (await must(
          "Finding the worktree",
          machine,
          wanted,
          "git rev-parse --show-toplevel",
        )) || wanted;

      // 5. On the list before setup runs, so a call cut short there finds it again.
      const data: GitData = {
        machineId,
        machine,
        path,
        repository,
        branch,
        base: base!,
      };
      const key = `${machineId}:${path}`;
      const track = async (setup?: string) => {
        const full = { ...data, ...(setup === undefined ? {} : { setup }) };
        // The one already there is changed where it is: one written before ids were kept has
        // another key.
        const there =
          before === undefined
            ? null
            : await bb.call(resources.update, {
                threadId,
                resourceId: before.id,
                detail: detailOf("worktree", full),
                data: full,
              });
        return (
          there ??
          bb.call(resources.track, {
            threadId,
            kind: "worktree",
            title: name,
            detail: detailOf("worktree", full),
            ownership: "owned",
            key,
            data: full,
          })
        );
      };
      let resource = await track(known?.setup);
      await note(machineId, data);

      // 6. Setup, once, and not waited for: an install can take minutes, and the agent can
      // read code meanwhile. It is handed to the commands plugin, which keeps it running after
      // this call, shows it on the thread's list and tells the agent when and how it ended.
      // What the call says, or else what memory says of the place this repository is: an
      // agent that forgets to pass a place's setup along still gets a copy that was set up.
      const remembered = await usePlaces(
        { id: machineId, name: machine },
        repository,
        given,
      );
      const command = input.setup ?? remembered;
      let setup: { exitCode: number; output: string } | undefined;
      let setupJob: string | undefined;
      let setupNote = "";
      if (
        command !== undefined &&
        command.trim() !== "" &&
        known?.setup !== command
      ) {
        let started: Awaited<ReturnType<typeof startSetup>> | null = null;
        try {
          started = await startSetup(machine, path, command);
        } catch (error) {
          // A setup that could not be started is told to the agent and leaves the worktree
          // usable. It is not written down as run, so calling again tries again.
          setupNote = `The setup command could not be started: ${error instanceof Error ? error.message : String(error)} Run it yourself with bash: ${command}`;
        }
        if (started?.outcome === "running") {
          // Written down as soon as it is running: a second call while it runs, or after it
          // failed, must not start it again. How it ended is in the word the thread is sent.
          setupJob = started.job;
          resource = await track(command);
          setupNote = `The setup command is running in the background as command ${setupJob} and was not waited for. You will get a message when it ends, saying whether it worked. Start reading code meanwhile, but wait for that message before running anything that needs installed dependencies (a build, tests, a dev server). It will not be run again by calling worktree again: if it fails, fix what it says and run it yourself with bash.`;
        } else if (started !== null) {
          // It is over: it ended at once, or this machine has no background and it was waited
          // for. Only one that worked is written down, so one that failed is tried again.
          setup = { exitCode: started.exitCode, output: tail(started.output) };
          if (started.exitCode === 0) resource = await track(command);
          setupNote =
            started.exitCode === 0
              ? "The setup command ran and finished with exit code 0."
              : `The setup command failed with exit code ${started.exitCode}.`;
        }
      }

      // 7. This is where the thread works from now on, and everyone in it is shown so.
      const standing = await bb.call(machines.current, { threadId });
      if (standing.machine?.id !== machineId || standing.cwd !== path) {
        await bb.call(machines.setCurrent, { threadId, machine, cwd: path });
      }
      // The thread list groups threads by where they mainly work: a thread's first worktree
      // says that. A courtesy, so it never fails the tool.
      await bb
        .call(threads.update, { threadId, place: name })
        .catch((error: unknown) =>
          bb.log.warn("The thread's place could not be set", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      const working: WorkingIn = {
        repository: name,
        machine,
        path,
        branch,
        base: base!,
      };
      await thread.report({
        kind: "git.working-in",
        data: working,
        key: `git.working-in:${key}`,
      });
      await bb.call(resources.refresh, { threadId, resourceId: resource.id });

      const message = [
        created
          ? `Made a worktree of ${name} at ${path} on ${machine}, on the new branch ${branch} from ${base}.`
          : `The worktree of ${name} at ${path} on ${machine} was already there, on ${branch} from ${base}.`,
        "You are working in it now: commands and file paths are relative to it.",
        fetched
          ? ""
          : "The remote could not be fetched, so the base may be behind it.",
        setupNote,
      ]
        .filter(Boolean)
        .join(" ");
      return {
        resourceId: resource.id,
        machine,
        path,
        repository,
        branch,
        base: base!,
        created,
        message,
        ...(setup === undefined ? {} : { setup }),
        ...(setupJob === undefined ? {} : { setupJob }),
      };
    });

    /**
     * The work a call means. Named, it is that resource. Otherwise it is the worktree or
     * repository the thread is standing in, the deepest where one is inside another; else the
     * worktree it made last; else its only repository.
     */
    const workOf = async (
      resourceId: string | undefined,
    ): Promise<{ resource: Resource; data: GitData }> => {
      if (resourceId !== undefined) return resourceOf(resourceId);
      const all = (await tracked()).flatMap((resource) => {
        const data = dataOf(resource);
        return data === null ? [] : [{ resource, data }];
      });
      const standing = await bb.call(machines.current, { threadId });
      const on = standing.machine;
      const inside = all
        .filter(
          ({ data }) =>
            on !== null &&
            isOn(data, on) &&
            standing.cwd !== null &&
            (standing.cwd === data.path ||
              standing.cwd.startsWith(`${data.path.replace(/\/$/, "")}/`)),
        )
        .sort((a, b) => b.data.path.length - a.data.path.length);
      const found =
        inside[0] ??
        all.filter(({ resource }) => resource.kind === "worktree").at(-1) ??
        (all.length === 1 ? all[0] : undefined);
      if (found === undefined) {
        return fail(
          "not_found",
          all.length === 0
            ? "This thread has no worktree or repository on its list"
            : "This thread has several repositories and is standing in none: say which with resourceId",
        );
      }
      return {
        resource: found.resource,
        data: await located(found.resource, found.data),
      };
    };

    bb.implement(git.status, async ({ resourceId, wake }) => {
      const { resource, data } = await workOf(resourceId);
      const looked = await inspect(data, true, wake !== false);
      return {
        resourceId: resource.id,
        machine: data.machine,
        path: data.path,
        ...looked,
      };
    });

    bb.implement(git.diff, async ({ resourceId, path, against }) => {
      const { data } = await workOf(resourceId);
      const script = `cd ${q(data.path)} 2>/dev/null || exit 0\n${diffScript(data.base, path, MAX_PATCH_BYTES, against ?? "base")}`;
      const { output } = await exec(data.machine, "/", script);
      const truncated = output.length > MAX_PATCH_BYTES;
      return {
        patch: truncated ? output.slice(0, MAX_PATCH_BYTES) : output,
        truncated,
      };
    });

    bb.implement(git.fileAt, async ({ resourceId, path, rev }) => {
      const { data } = await workOf(resourceId);
      if (rev.startsWith("-")) fail("invalid", "That is not a revision");
      const script = `cd ${q(data.path)} 2>/dev/null || { echo "exists=0"; exit 0; }\n${fileAtScript(data.base, path, rev, MAX_FILE_BYTES)}`;
      const { output } = await exec(data.machine, "/", script);
      const mark = output.indexOf("--content\n");
      const head = mark === -1 ? output : output.slice(0, mark);
      const field = (name: string) =>
        new RegExp(`^${name}=(\\d+)$`, "m").exec(head)?.[1];
      const exists = field("exists") === "1";
      const binary = field("binary") === "1";
      return {
        text:
          !exists || binary || mark === -1
            ? null
            : output.slice(mark + "--content\n".length),
        exists,
        binary,
        truncated: Number(field("size") ?? 0) > MAX_FILE_BYTES,
      };
    });

    bb.implement(git.commit, async ({ resourceId, message }, { caller }) => {
      const { resource, data } = await resourceOf(resourceId);
      // Who the commit is by: whoever asked for it, which for the agent is the thread's creator.
      const person =
        caller.user === null
          ? null
          : await bb.person(caller.user).catch(() => null);
      const who =
        person === null || person.email === undefined || person.email === ""
          ? null
          : {
              name: person.name.replace(/[<>\n]/g, " ").trim() || "bb",
              email: person.email,
            };
      const script = [
        `git add -A 2>&1 || exit 1`,
        `if git diff --cached --quiet; then echo "nothing-to-commit"; exit 0; fi`,
        // The work is the thread's creator's: the commit says so, whatever
        // the machine is set up as. A machine nobody set up has no name to commit as, and git
        // refuses without one, so there the person, or failing that bb, is the committer too.
        ...(who === null
          ? []
          : [
              // A sandbox whose owner connected GitHub already says who they are there.
              `[ -n "$GIT_AUTHOR_EMAIL" ] || export GIT_AUTHOR_NAME=${q(who.name)} GIT_AUTHOR_EMAIL=${q(who.email)}`,
            ]),
        `[ -n "$(git config user.email)" ] || export GIT_COMMITTER_NAME=${q(who?.name ?? "bb")} GIT_COMMITTER_EMAIL=${q(who?.email ?? "bb@localhost")} GIT_AUTHOR_NAME="\${GIT_AUTHOR_NAME:-bb}" GIT_AUTHOR_EMAIL="\${GIT_AUTHOR_EMAIL:-bb@localhost}"`,
        `git commit -q -m ${q(message)} 2>&1 || exit 1`,
        `echo "commit=$(git rev-parse --short HEAD)"`,
      ].join("\n");
      const output = await must("The commit", data.machine, data.path, script);
      await bb.call(resources.refresh, { threadId, resourceId: resource.id });
      if (output.includes("nothing-to-commit")) {
        return {
          committed: false,
          commit: null,
          message: "There was nothing to commit.",
        };
      }
      const commit = /commit=(\S+)/.exec(output)?.[1] ?? null;
      return {
        committed: true,
        commit,
        message: `Committed ${commit ?? ""} in ${data.path}.`,
      };
    });

    /**
     * Directories already asked about, by machine and path: the repository each is in, or null
     * for none. A cache and nothing more: losing it costs one `git rev-parse` per directory.
     */
    const asked = new Map<string, string | null>();

    /** Put the repository a tool call worked in on the list, if nobody has. */
    const noticeTouched = async (
      tool: string,
      args: Record<string, unknown>,
    ) => {
      const current = await bb.call(machines.current, { threadId });
      const named =
        typeof args.machine === "string"
          ? args.machine.trim().toLowerCase()
          : "";
      // A call on another machine than the thread's is rare, and not worth a lookup per call.
      if (current.machine === null || !current.machine.realPrograms) return;
      if (named !== "" && named !== current.machine.name.toLowerCase()) return;
      const machine = current.machine.name;
      const machineId = current.machine.id;
      const cwd = current.cwd ?? current.home ?? "/";
      const path = typeof args.path === "string" ? args.path : null;
      if (tool !== "bash" && path === null) return;
      const dir =
        tool === "bash" || path === null
          ? cwd
          : dirname(resolvePath(cwd, path));
      const command = typeof args.command === "string" ? args.command : "";
      // `git init` and `git clone` make a repository where there was none.
      if (tool === "bash" && /\bgit\b/.test(command)) {
        for (const [key, top] of asked) if (top === null) asked.delete(key);
      }
      const key = `${machineId}:${dir}`;
      let top = asked.get(key);
      if (top === undefined) {
        const found = await exec(
          machine,
          "/",
          `cd ${q(dir)} 2>/dev/null && git rev-parse --show-toplevel 2>/dev/null`,
          QUICK_MS,
        );
        top =
          found.exitCode === 0 && found.output.trim().startsWith("/")
            ? found.output.trim()
            : null;
        // A repository the machine's whole home sits inside is where the machine was put, not
        // what the thread is working on: a machine that is a folder in somebody's checkout.
        const home = current.home;
        if (
          top !== null &&
          home !== null &&
          (home === top || home.startsWith(`${top}/`))
        ) {
          top = null;
        }
        asked.set(key, top);
        if (top === null) return;
        const listed = (await tracked()).some((one) => {
          const data = dataOf(one);
          return (
            data !== null && isOn(data, current.machine!) && data.path === top
          );
        });
        if (listed) return;
        await bb.call(resources.track, {
          threadId,
          kind: "repository",
          title: basename(top),
          detail: `${top} on ${machine}`,
          ownership: "referenced",
          key: `${machineId}:${top}`,
          data: { machineId, machine, path: top },
        });
      }
    };

    bb.agent.extend({
      sections: [
        section("git", () =>
          [
            "To work on a git repository, call `worktree` first with the repository (a path on the machine, or an address to clone). It gives this thread a branch and a directory of its own, and you work there from then on, so other threads on the same machine are not disturbed. Work straight in an existing checkout only when the person asked you to work in theirs.",
            "A worktree's setup command (an install, say) is started in the background and `worktree` returns without waiting for it: you get a message when it ends, saying whether it worked. Read code meanwhile, and wait for that message before you build, test or run anything that needs what it installs.",
            "People see your changes as a diff against the base branch, uncommitted work included. Commit with `commit` when you are asked to, or when a piece of work is done and a commit was asked for; do not push unless the person asked for that.",
          ].join("\n"),
        ),
      ],
      hooks: [
        hook(GenerationTask, {
          // After a round of tools the files may have changed: have the list say so.
          async afterTools() {
            await noteOwned().catch((error) =>
              bb.log.debug("git: worktrees were not written down", {
                reason: String(error),
              }),
            );
            try {
              // Each is a look at a machine, and they are independent: looked at together, the
              // next turn waits for the slowest rather than for all of them one after another.
              await Promise.all(
                (await tracked()).map((resource) =>
                  bb.call(resources.refresh, {
                    threadId,
                    resourceId: resource.id,
                  }),
                ),
              );
            } catch (error) {
              bb.log.warn("Git resources could not be refreshed", {
                reason: String(error),
              });
            }
          },
        }),
        hook(ToolTask, {
          // Never the tool call's problem: whatever goes wrong here, its result stands.
          async afterTool(call) {
            if (!["write", "edit", "bash"].includes(call.name))
              return undefined;
            try {
              await noticeTouched(call.name, call.arguments);
            } catch (error) {
              bb.log.debug("A tool's repository could not be looked for", {
                reason: String(error),
              });
            }
            return undefined;
          },
        }),
      ],
    });
  },
});
