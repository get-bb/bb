import {
  definePlugin,
  doc,
  fail,
  models,
  type ServerApi,
  threadHost,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import {
  type PendingRequest,
  THINKING_LEVELS,
  type ThinkingLevel,
  type ThreadState,
} from "@bb-box/agents-protocol";
import { resources } from "../resources/contract.ts";
import {
  type SubThread,
  type SubThreadOutcome,
  type SubThreadReport,
  type SubThreadStatus,
  subthreads,
} from "./contract.ts";

/** How many sub-threads of one thread may be at work at once. */
export const MAX_WORKING_SUBTHREADS = 24;
const MAX_TITLE_CHARS = 60;
const MAX_TASK_CHARS = 8_000;

/** The row a sub-thread's word becomes in the thread that started it. */
export const REPORTED = "subthreads.reported";

const NUDGE =
  '<meta kind="subthread">A sub-thread of yours has sent word, above. The user has not read it: tell them what matters from it in your own words, or carry on with the work it was for. You do not need to wait for sub-threads that are still working.</meta>';

/** What the parent keeps about a sub-thread beyond what it lists. */
type Child = SubThread & {
  /** The id of the sub-thread's last answer that was reported, so none is reported twice. */
  reported: string | null;
  /** How it last came to rest, for when it is looked at again with nothing new to report. */
  rested: SubThreadStatus | null;
  /** How many times it was given something to do, which tells one stop from the next. */
  asked: number;
  /**
   * What it waits on a person for, as it was when last looked at. It is asked on this thread,
   * where the people are: each names the thread to give the answer in.
   */
  requests?: PendingRequest[];
};

/** What a thread knows about the sub-threads it started. */
const ChildrenDoc = doc<{
  children: Record<string, Child>;
  order: string[];
  /** Messages waiting to be carried to a sub-thread by the server store's copy of the plugin. */
  outbox: Record<string, { childId: string; text: string }>;
}>("subthreads.children", () => ({ children: {}, order: [], outbox: {} }));

/**
 * What the agent is told of a sub-thread's word, as the message that gives it a turn. The row
 * is for people; this is all the agent sees of it.
 */
export const noteOf = ({
  childId,
  title,
  outcome,
  text,
}: SubThreadReport): string => {
  const told =
    outcome === "reported"
      ? `[Your sub-thread "${title}" (id ${childId}) has reported back. This is its report.]\n\n${text}`
      : `[Your sub-thread "${title}" (id ${childId}) failed before it could report: ${text}]`;
  return `${told}\n\n${NUDGE}`;
};

const live = (status: SubThreadStatus) =>
  status === "working" || status === "waiting";

const titleOf = (task: string) => {
  const line = task.trim().split("\n")[0]!.trim();
  return line.length > MAX_TITLE_CHARS
    ? `${line.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`
    : line;
};

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let text = "";
  for (const byte of bytes) text += (byte % 36).toString(36);
  return `sub-${text}`;
}

const view = ({
  reported: _reported,
  rested: _rested,
  asked: _asked,
  requests: _requests,
  ...shown
}: Child) => shown satisfies SubThread;

/**
 * A sub-thread's requests as the thread that started it lists them. One that the sub-thread
 * itself lists for a sub-thread of its own already names where it is answered, and keeps it:
 * so a request rises to the thread at the top, whatever the depth.
 */
const raised = (
  child: Child,
  requests: readonly PendingRequest[],
): PendingRequest[] =>
  requests.map((request) => ({
    ...request,
    threadId: request.threadId ?? child.id,
    from: request.from ?? child.title,
  }));

const sameRequests = (
  a: readonly PendingRequest[],
  b: readonly PendingRequest[],
) => a.length === b.length && a.every((one, index) => one.id === b[index]!.id);

const STOP = [
  { id: "stop", label: "Stop", confirm: "Stop this sub-thread's work?" },
] as const;

/**
 * Sub-threads: a thread hands a piece of work that stands on its own to another thread, which
 * works in the background and reports back. A sub-thread is a real thread, with its own agent
 * and its own resources; what makes it a sub-thread is that the thread that started it is the
 * only one that writes in it, and that its answer goes back there.
 *
 * Word comes back by way of the server's store: a thread's events are heard in its own realm and
 * there, so the store's copy of this plugin hears a sub-thread come to rest and tells the parent, which reads the answer and reports it to its own agent.
 */
export const subthreadsPlugin = definePlugin({
  manifest: {
    id: "subthreads",
    name: "Sub-threads",
    description:
      "A thread hands work that stands on its own to another thread, which reports back.",
    requires: ["resources"],
  },
  contracts: [subthreads],
  server(bb: ServerApi) {
    if (bb.realm === "store" && bb.store?.person === null) {
      const tell = async ({ threadId }: { threadId: string }) => {
        try {
          const summary = await bb.call(threads.get, { threadId });
          if (summary.kind !== "sub" || summary.parentId === null) return;
          await bb.call(subthreads.settled, {
            threadId: summary.parentId,
            childId: threadId,
          });
        } catch (error) {
          // The thread or its parent was deleted in the meantime: there is nobody to tell.
          bb.log.debug("a sub-thread's word was not carried", {
            threadId,
            error: String(error),
          });
        }
      };
      bb.on(threads.idle, tell);
      // Heard as well so that a sub-thread given more to do is listed as working again.
      bb.on(threads.active, tell);
      bb.on(subthreads.outbound, async ({ threadId, childId, messageId }) => {
        try {
          const { text } = await bb.call(subthreads.take, {
            threadId,
            messageId,
          });
          if (text === null) return;
          await bb.call(threads.send, {
            threadId: childId,
            text,
            requestId: messageId,
          });
        } catch (error) {
          bb.log.warn("a message to a sub-thread was not delivered", {
            childId,
            error: String(error),
          });
          // The parent listed it as working when it sent this. Have it look again.
          await bb
            .call(subthreads.settled, { threadId, childId })
            .catch(() => {});
        }
      });
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) {
      // The same kind as in a thread, so that every place says what can be done to one.
      bb.add(resources.kind, {
        kind: "thread",
        label: "Sub-thread",
        actions: STOP,
      });
      return;
    }
    const threadId = thread.id;
    const children = thread.doc(ChildrenDoc);
    const known = async (childId: string) =>
      (await children.get()).children[childId];

    const announce = () => {
      bb.emit(subthreads.changed, { threadId });
      // Only those who may read the thread are told its sub-threads changed.
      bb.changed(subthreads.list, { threadId });
    };

    /** Say on the thread's list of resources how a sub-thread is getting on. */
    const show = async (resourceId: string | null, status: SubThreadStatus) => {
      if (resourceId === null) return;
      await bb
        .call(resources.update, { threadId, resourceId, state: { status } })
        .catch((error) =>
          bb.log.warn("a sub-thread's resource was not updated", { error }),
        );
    };

    /** Record how a sub-thread is getting on, and say so where it shows if that changed. */
    const move = async (
      childId: string,
      status: SubThreadStatus,
      more?: (child: Child) => void,
    ): Promise<Child | null> => {
      const result = await children.update((state) => {
        const child = state.children[childId];
        if (child === undefined) return null;
        const changed = child.status !== status;
        child.status = status;
        more?.(child);
        return { changed, child: { ...child } };
      });
      if (result === null) return null;
      if (result.changed) {
        await show(result.child.resourceId, status);
        announce();
      }
      return result.child;
    };

    /**
     * Have the thread say again what it is doing: what it lists as waiting on a person changed
     * outside a run of its own, and perhaps with nobody watching it.
     */
    const retell = () =>
      bb
        .call(threads.refresh, { threadId })
        .catch((error) =>
          bb.log.debug("the thread's status was not told again", { error }),
        );

    /** Keep what a sub-thread waits on a person for, which this thread lists as its own. */
    const ask = async (
      childId: string,
      requests: PendingRequest[],
    ): Promise<void> => {
      const kept = (await known(childId))?.requests ?? [];
      if (sameRequests(kept, requests)) return;
      await children.update((state) => {
        const child = state.children[childId];
        if (child !== undefined) child.requests = requests;
      });
      await retell();
    };

    /**
     * Stop a sub-thread that is at work or waiting, and write here that it was stopped. Nobody
     * is woken: the agent stopped it itself, or a person did and knows of it, and the list the
     * agent is shown says it was stopped. Returns undefined for one that had come to rest.
     */
    const halt = async (
      child: Child,
      text: string,
    ): Promise<Child | undefined> => {
      if (!live(child.status)) return undefined;
      const now = bb.now();
      // Marked first: stopping it brings it to rest, which must not be taken for a failure.
      const stopped = await move(child.id, "stopped", (one) => {
        one.endedAt = now;
        one.rested = "stopped";
        // Its own stop takes back what it asked; nothing of it is asked here any more.
        one.requests = [];
      });
      // Stopping it stops what it started in turn: its own copy of this plugin hears the stop.
      await bb.call(threads.stop, { threadId: child.id }).catch((error) => {
        bb.log.debug("a sub-thread could not be stopped", {
          childId: child.id,
          error: String(error),
        });
      });
      if ((child.requests ?? []).length > 0) await retell();
      const data: SubThreadReport = {
        childId: child.id,
        title: child.title,
        outcome: "stopped",
        text,
        at: now,
      };
      await thread.report({
        kind: REPORTED,
        data,
        key: `subthreads:${child.id}:stopped:${child.asked}`,
      });
      return stopped ?? child;
    };

    /**
     * Look at a sub-thread and bring what this thread knows of it up to date. When it has come
     * to rest with an answer that was not reported yet, report it and give the agent a turn.
     * Safe to call at any time and more than once: the report is keyed by the answer.
     */
    const settle = async (childId: string): Promise<void> => {
      const child = await known(childId);
      // One that was stopped stays stopped until it is given something new to do.
      if (child === undefined || child.status === "stopped") return;
      const now = bb.now();
      let state: ThreadState;
      try {
        state = await bb.call(threads.state, { threadId: childId });
      } catch {
        // It was deleted. There is nothing to report and nothing to wait for.
        await move(childId, "stopped", (one) => void (one.endedAt = now));
        return;
      }
      // What it waits on a person for is asked here, where the people are.
      await ask(childId, raised(child, state.requests));
      if (state.busy || state.status === "working") {
        await move(childId, "working");
        return;
      }
      // Waiting on a person, for an approval or an answer: that is theirs to give, so the agent
      // is not woken.
      if (state.status === "waiting") {
        await move(childId, "waiting");
        return;
      }
      const last = state.messages.findLast(
        (message) => message.role === "assistant",
      );
      if (last !== undefined && last.id === child.reported) {
        await move(childId, child.rested ?? "done");
        return;
      }
      const said = (last?.parts ?? [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n\n")
        .trim();
      let outcome: SubThreadOutcome = "reported";
      let text = said;
      if (last?.status === "aborted") {
        // Someone stopped it from its own page.
        outcome = "stopped";
        text = "It was stopped before it had finished.";
      } else if (last === undefined || last.status === "error" || said === "") {
        outcome = "failed";
        text =
          last?.status === "error"
            ? (last.error ?? "The model could not be reached.")
            : "It ended without an answer.";
      }
      const { title } = child;
      const data: SubThreadReport = { childId, title, outcome, text, at: now };
      await thread.report({
        kind: REPORTED,
        data,
        // A stop is a person's doing and they know of it, so it is written and nobody is woken.
        ...(outcome === "stopped" ? {} : { note: noteOf(data) }),
        key: `subthreads:${childId}:${last?.id ?? "none"}`,
      });
      const rested: SubThreadStatus =
        outcome === "reported"
          ? "done"
          : outcome === "failed"
            ? "failed"
            : "stopped";
      const lastId = last?.id ?? null;
      await move(childId, rested, (one) => {
        // Two looks at the same answer count as one report.
        if (one.reported !== lastId || one.reports === 0) one.reports += 1;
        one.reported = lastId;
        one.rested = rested;
        one.endedAt = now;
      });
    };

    bb.implement(subthreads.list, async () => {
      const state = await children.get();
      return {
        subthreads: state.order.flatMap((id) =>
          state.children[id] ? [view(state.children[id])] : [],
        ),
      };
    });

    bb.implement(subthreads.settled, async ({ childId }) => {
      await settle(childId);
      return { ok: true as const };
    });

    bb.implement(subthreads.take, async ({ messageId }) => ({
      text: await children.update((state) => {
        const waiting = state.outbox[messageId];
        if (waiting === undefined) return null;
        delete state.outbox[messageId];
        return waiting.text;
      }),
    }));

    bb.implement(subthreads.stop, async ({ childId }, { caller }) => {
      if ((await known(childId)) === undefined) {
        fail("not_found", "This thread has no such sub-thread");
      }
      // It may have come to rest with word that has not arrived here yet: that is reported first.
      await settle(childId);
      const child = await known(childId);
      if (child === undefined)
        fail("not_found", "This thread has no such sub-thread");
      const stopped = await halt(
        child!,
        caller.door === "agent"
          ? "The thread that started it stopped it before it had finished."
          : "It was stopped before it had finished.",
      );
      return view(stopped ?? child!);
    });

    // Stopping a thread stops the sub-threads it started, and through them theirs.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input);
      const state = await children.get();
      for (const id of state.order) {
        const child = state.children[id];
        if (child === undefined || !live(child.status)) continue;
        try {
          // It may have come to rest with word that has not arrived here yet: that is kept.
          await settle(id);
          const now = await known(id);
          if (now !== undefined)
            await halt(now, "It was stopped with the thread that started it.");
        } catch (error) {
          bb.log.warn("a sub-thread was not stopped with its parent", {
            id,
            error: String(error),
          });
        }
      }
      return result;
    });

    // What this thread's sub-threads wait on a person for is asked here: a sub-thread has no
    // people of its own, and the ones who may answer for it are this thread's.
    bb.add(threadHost.requests, {
      id: "subthreads",
      list: async () => {
        const state = await children.get();
        return state.order.flatMap((id) => {
          const child = state.children[id];
          return child !== undefined && live(child.status)
            ? (child.requests ?? [])
            : [];
        });
      },
      watch: async (listener) =>
        (await children.watch?.(listener)) ?? (() => {}),
    });

    bb.add(timeline.row, {
      kind: REPORTED,
      render: (data) => {
        const report = data as SubThreadReport;
        return {
          title:
            report.outcome === "reported"
              ? `${report.title} reported`
              : report.outcome === "failed"
                ? `${report.title} failed`
                : `${report.title} was stopped`,
          detail: report.text,
          status: report.outcome === "failed" ? "error" : "done",
          fields: [{ label: "Sub-thread", value: report.childId }],
        };
      },
    });

    const childOf = (data: unknown): string | undefined => {
      const id = (data as { threadId?: unknown } | null)?.threadId;
      return typeof id === "string" ? id : undefined;
    };
    // Replaces the plain kind of the same name, to add what can be done to a sub-thread.
    bb.add(resources.kind, {
      kind: "thread",
      label: "Sub-thread",
      actions: STOP,
      derive: async (resource) => {
        const id = childOf(resource.data);
        const child = id === undefined ? undefined : await known(id);
        return child === undefined ? undefined : { status: child.status };
      },
      act: async (resource, action) => {
        const id = childOf(resource.data);
        if (action !== "stop" || id === undefined) return;
        if ((await known(id)) === undefined) {
          // A thread the agent put on the list by hand, which this thread did not start.
          return "This thread did not start that one, so it is not its to stop.";
        }
        const stopped = await bb.call(subthreads.stop, {
          threadId,
          childId: id,
        });
        return `"${stopped.title}" is ${stopped.status}.`;
      },
    });

    const text = (value: string) => ({
      output: [{ type: "text" as const, text: value }],
    });
    const refuse = (value: string) => ({ ...text(value), isError: true });
    const describe = (child: Child) =>
      `- ${child.id} [${child.status}] ${child.title}`;

    /** What a sub-thread runs on, where the agent chose: absent, the person's default. */
    type RunsOn = { model?: string; thinking?: ThinkingLevel };

    const listModels = async () => {
      const offered = await bb.call(models.list, {});
      const lines = offered.models.map((model) => {
        const levels = model.thinking?.length
          ? ` thinking: ${model.thinking.join("/")}`
          : "";
        const images = model.images === false ? " no images" : "";
        return `- ${model.id} (${model.name})${levels}${images}`;
      });
      return text(`Default: ${offered.default}\n${lines.join("\n")}`);
    };

    const start = async (
      task: string,
      wanted: string | undefined,
      runsOn: RunsOn,
    ) => {
      const info = await thread.info();
      if (info.parentId !== null) {
        return refuse(
          "A sub-thread cannot start sub-threads of its own. Do the work here, and say in your report what is left to do.",
        );
      }
      const working = Object.values((await children.get()).children).filter(
        (child) => child.status === "working",
      ).length;
      if (working >= MAX_WORKING_SUBTHREADS) {
        return refuse(
          `There are already ${MAX_WORKING_SUBTHREADS} sub-threads at work. Wait for one to report, or stop one.`,
        );
      }
      const title = (wanted?.trim() || titleOf(task)).slice(0, MAX_TITLE_CHARS);
      let created;
      try {
        created = await bb.call(threads.create, {
          parentId: threadId,
          text: task,
          private: info.private,
          requestId: randomId(),
          ...runsOn,
        });
      } catch (error) {
        // A model that is not offered is the agent's to fix, not a failure of the tool.
        const said = error instanceof Error ? error.message : String(error);
        if (runsOn.model !== undefined && said.includes("Unknown model")) {
          return refuse(`${said}. Use action "models" to see which there are.`);
        }
        throw error;
      }
      const childId = created.id;
      // The thread is named for people, who see it in their list. Not worth failing for.
      await bb
        .call(threads.update, { threadId: childId, title })
        .catch(() => {});
      const resource = await bb
        .call(resources.track, {
          threadId,
          kind: "thread",
          title,
          data: { threadId: childId },
          ownership: "owned",
          key: childId,
          state: { status: "working" },
        })
        .catch((error) => {
          bb.log.warn("a sub-thread was not put on the list of resources", {
            error,
          });
          return null;
        });
      const now = bb.now();
      await children.update((state) => {
        state.children[childId] = {
          id: childId,
          title,
          task,
          status: "working",
          startedAt: now,
          endedAt: null,
          reports: 0,
          resourceId: resource?.id ?? null,
          reported: null,
          rested: null,
          asked: 1,
        };
        if (!state.order.includes(childId)) state.order.push(childId);
      });
      announce();
      // It may have come to rest before it was written down here, and then nobody was told.
      await settle(childId).catch((error) =>
        bb.log.warn("a sub-thread was not looked at", { error }),
      );
      return {
        ...text(
          `Started sub-thread ${childId}, "${title}". It is working in the background and its report will reach you when it is ready. Do not wait for it.`,
        ),
        // For whatever draws the call: which thread it started, and the model it runs on.
        details: { childId, title, model: created.model },
      };
    };

    const message = async (childId: string, said: string) => {
      const state = await children.get();
      const child = state.children[childId];
      if (child === undefined)
        return refuse(`There is no sub-thread ${childId}. Use list.`);
      const working = Object.values(state.children).filter(
        (one) => one.status === "working",
      );
      if (
        child.status !== "working" &&
        working.length >= MAX_WORKING_SUBTHREADS
      ) {
        return refuse(
          `There are already ${MAX_WORKING_SUBTHREADS} sub-threads at work. Wait for one to report, or stop one.`,
        );
      }
      const messageId = randomId();
      await children.update((next) => {
        next.outbox[messageId] = { childId, text: said };
      });
      await move(childId, "working", (one) => {
        one.task = said;
        one.asked += 1;
      });
      // Only the host writes in a sub-thread, and a tool runs as the agent. The server store's copy
      // of this plugin does its work as the host, so the message goes by way of it.
      bb.emit(subthreads.outbound, { threadId, childId, messageId });
      return text(
        `Sent to sub-thread ${childId}, "${child.title}". Its report will reach you when it is ready. Do not wait for it.`,
      );
    };

    bb.agent.extend({
      sections: [
        section("subthreads", async () => {
          const info = await thread.info().catch(() => null);
          if (info !== null && info.parentId !== null) {
            return "You are a sub-thread: another thread started you with the task in your first message, and nobody else writes here. Do that task. Your last message when you come to rest is your report, and it is all that thread will read of your work, so make it complete: what you did, where the work lives, and what is left.";
          }
          const state = await children.get().catch(() => null);
          const at = (state?.order ?? []).flatMap((id) => {
            const child = state!.children[id];
            return child !== undefined &&
              (live(child.status) || child.status === "stopped")
              ? [describe(child)]
              : [];
          });
          return [
            "You can hand work to sub-threads with the `subthread` tool. A sub-thread is a thread of its own, with its own agent, that works in the background and reports back to you. Use one for a piece of work that takes many steps and stands on its own and can run beside this conversation, such as research, comparing options or a change to code in a worktree of its own, and start several when the pieces do not depend on each other. Do not use one for something quick, or for something you must know before you can reply.",
            "A sub-thread starts with nothing but the task you give it: it knows nothing of this conversation. So the task must say everything it needs: where the work lives (the machine, the folder, the repository and branch), what to do, and what to report back.",
            "After starting them, say in a sentence what you started, and do not wait: each report reaches you by itself when it is ready and gives you a turn then. Do not poll, and do not do the same work yourself in the meantime.",
            ...(at.length === 0
              ? []
              : ["Your sub-threads that have not reported:", ...at]),
          ].join("\n");
        }),
      ],
      tools: [
        defineTool({
          name: "subthread",
          description:
            "Hand work to sub-threads: threads of their own, each with its own agent, that work in the background while you stay free to talk with the user. " +
            'action "start" needs `task`, and takes `title` (a few words to call it by) and `model`/`thinking` (default: the person\'s); "models" lists the models to pick from; "message" needs `id` and `task` (more for one that is at work, or something new for one that has finished); "stop" needs `id`; "list" shows the ones this thread started and how each is getting on. ' +
            "A sub-thread starts with nothing but its task and knows nothing of this conversation, so write the task to stand on its own: where the work lives, what to do, and what to report back. " +
            "Starting one returns at once. Its report reaches you later as a message and gives you a turn then, so do not wait for it, check on it, or do the same work yourself in the meantime. People can open a sub-thread and read along.",
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("start"),
              Type.Literal("message"),
              Type.Literal("stop"),
              Type.Literal("list"),
              Type.Literal("models"),
            ]),
            id: Type.Optional(
              Type.String({
                description: "A sub-thread's id, from start or list",
              }),
            ),
            title: Type.Optional(
              Type.String({ description: "A few words to call it by" }),
            ),
            task: Type.Optional(
              Type.String({ description: "What it should do and report back" }),
            ),
            model: Type.Optional(
              Type.String({
                description: 'For start: `provider/model`, from "models"',
              }),
            ),
            thinking: Type.Optional(
              Type.Union(
                THINKING_LEVELS.map((level) => Type.Literal(level)),
                { description: "For start: how much it reasons" },
              ),
            ),
          }),
          execute: async (args) => {
            if (args.action === "list") {
              const state = await children.get();
              const all = state.order.flatMap((id) => state.children[id] ?? []);
              return text(
                all.length === 0
                  ? "This thread has started no sub-threads."
                  : all.map(describe).join("\n"),
              );
            }
            if (args.action === "models") return listModels();
            if (args.action === "stop") {
              if (args.id === undefined) return refuse("stop needs an id");
              if ((await known(args.id)) === undefined) {
                return refuse(`There is no sub-thread ${args.id}. Use list.`);
              }
              const stopped = await bb.call(subthreads.stop, {
                threadId,
                childId: args.id,
              });
              return text(
                stopped.status === "stopped"
                  ? `Stopped sub-thread ${stopped.id}, "${stopped.title}".`
                  : `Sub-thread ${stopped.id}, "${stopped.title}", had already come to rest (${stopped.status}).`,
              );
            }
            const task = args.task?.trim() ?? "";
            if (task === "") return refuse(`${args.action} needs a task`);
            if (task.length > MAX_TASK_CHARS) {
              return refuse(
                `A task can be at most ${MAX_TASK_CHARS} characters.`,
              );
            }
            if (args.action === "message") {
              if (args.id === undefined) return refuse("message needs an id");
              return message(args.id, task);
            }
            const model = args.model?.trim();
            return start(task, args.title, {
              ...(model ? { model } : {}),
              ...(args.thinking === undefined
                ? {}
                : { thinking: args.thinking }),
            });
          },
        }),
      ],
    });
  },
});
