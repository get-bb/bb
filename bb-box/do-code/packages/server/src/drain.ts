// A server asked to stop lets the model requests and tool calls in flight finish, for a while,
// and starts no new ones: what a restart would otherwise cut is a reply asked of the model again
// and a tool call that comes back "interrupted and may have partially run".
//
// A new request or call is held at its start, in a hook that runs before pi-durable records
// anything of it: `beforeRequest` for a request, `beforeTool` for a call (before the call's
// intent is stored, after which a cut call is "interrupted"). A Harness that is closed leaves a
// task it stopped `pending`, not cut off (pi-durable 1.5: "a close is not a crash"), so a held
// request or call is simply made when the thread runs again. `test/drain.test.ts` pins both.
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  type Extension,
  GenerationTask,
  type Harness,
  hook,
  ToolTask,
} from "@earendil-works/pi-durable";

/** What a drain did, for the line it logs. */
export type DrainReport = {
  /** How long it waited. */
  readonly ms: number;
  /** Requests and calls under way when it began. */
  readonly inFlight: number;
  /** Of those, the ones still under way when it stopped waiting: a close cuts them. */
  readonly cut: number;
  /** New requests and calls held at their start: made after the restart. */
  readonly held: number;
  /** Threads with something under way, or held, when it began. */
  readonly threads: number;
};

type Member = {
  readonly harness: Harness;
  readonly context: Context;
  /** Tasks held at a hook, by id. */
  readonly held: Set<number>;
};

const POLL_MS = 50;

/**
 * The drain of one server: each thread's Harness joins it with the extension it returns, and
 * `drain()` holds what starts from then on and waits for what was under way.
 */
export class Drain {
  #draining = false;
  readonly #members = new Set<Member>();
  #heldTotal = 0;

  get draining(): boolean {
    return this.#draining;
  }

  /**
   * A Harness's place in the drain: install `extension` in its registry (first, and outside any
   * deadline a plugin's hook is given), and `leave()` when it closes.
   */
  join(
    harness: Harness,
    context: Context,
  ): { extension: Extension; leave(): void } {
    const member: Member = { harness, context, held: new Set() };
    this.#members.add(member);
    const hold = (taskId: number, signal: AbortSignal | undefined) =>
      this.#hold(member, taskId, signal);
    return {
      extension: defineExtension({
        name: "do-code-drain",
        hooks: [
          hook(GenerationTask, {
            beforeRequest: async (_request, api, context) => {
              await hold(api.taskId, context.abortSignal);
              return undefined;
            },
          }),
          hook(ToolTask, {
            beforeTool: async (_call, api, context) => {
              await hold(api.taskId, context.abortSignal);
              return undefined;
            },
          }),
        ],
      }),
      leave: () => {
        this.#members.delete(member);
      },
    };
  }

  /** Resolves at once, or while draining never: it fails when the Harness closes under it. */
  #hold(
    member: Member,
    taskId: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    if (!this.#draining) return Promise.resolve();
    member.held.add(taskId);
    this.#heldTotal++;
    return new Promise<void>((_, reject) => {
      const stop = () => {
        member.held.delete(taskId);
        reject(signal?.reason ?? new Error("The server is stopping"));
      };
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    });
  }

  /** The tasks of a member that are running and not held. */
  async #running(member: Member): Promise<number[]> {
    try {
      const { tasks } = await member.harness.inspect(member.context);
      return tasks
        .filter(
          ({ record, state }) =>
            state.kind === "running" && !member.held.has(record.id),
        )
        .map(({ record }) => record.id);
    } catch {
      // Closed meanwhile: nothing of it is waited for.
      return [];
    }
  }

  /**
   * Hold every request and call that starts from now on, and wait up to `withinMs` for those
   * under way to end. One way: a server that drained is closed next.
   */
  async drain(withinMs: number): Promise<DrainReport> {
    this.#draining = true;
    const began = performance.now();
    const look = async () =>
      new Map(
        await Promise.all(
          [...this.#members].map(
            async (member) => [member, await this.#running(member)] as const,
          ),
        ),
      );
    const first = await look();
    const inFlight = count(first);
    const threads = [...first].filter(
      ([member, ids]) => ids.length > 0 || member.held.size > 0,
    ).length;
    let now = first;
    while (count(now) > 0 && performance.now() - began < withinMs) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      now = await look();
    }
    // What runs still, held at nothing, is cut by the close: a request or call under way since
    // before the drain, or a task that began during it and has no hold (a compaction, say).
    const cut = count(now);
    return {
      ms: Math.round(performance.now() - began),
      inFlight,
      cut,
      held: this.#heldTotal,
      threads,
    };
  }
}

const count = (running: Map<Member, number[]>) =>
  [...running.values()].reduce((sum, ids) => sum + ids.length, 0);
