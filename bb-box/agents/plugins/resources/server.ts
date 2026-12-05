import {
  type Caller,
  definePlugin,
  doc,
  fail,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import type { Json, Resource } from "@bb-box/agents-protocol";
import { type ResourceKind, resources } from "./contract.ts";

/** The thread's list. Kept in order of when each thing was first put on it. */
const ListDoc = doc<{
  items: Record<string, Resource & { key?: string }>;
  order: string[];
}>("resources.list", () => ({ items: {}, order: [] }));

const MAX_RESOURCES = 200;

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  let text = "";
  for (const byte of bytes) text += (byte % 36).toString(36);
  return `res_${text}`;
}

/** Who put something on the list, from who made the call. */
function addedBy(caller: Caller): Resource["addedBy"] {
  // A plugin's tool that made the thing is what tracked it.
  const plugin = caller.via.findLast((id) => !id.startsWith("app:"));
  if (plugin !== undefined && plugin !== "resources")
    return { type: "tool", id: plugin };
  if (caller.door === "agent" || caller.user === null) return { type: "agent" };
  return { type: "user", id: caller.user };
}

/**
 * Resources: what a thread is working on. The list is a document on the thread, so everyone in
 * the thread sees the same one, live, and what a person can see of the work comes from it: a
 * tracked worktree has a diff, a tracked command has its output. The agent chooses what is on
 * it, tools that make a thing track it, and a person can add and remove.
 */
export const resourcesPlugin = definePlugin({
  manifest: {
    id: "resources",
    name: "Resources",
    description:
      "The list of what a thread is working on, which the info sidebar shows.",
    core: true,
  },
  contracts: [resources],
  server(bb: ServerApi) {
    // Kinds that need no code: a thing on a machine, or another thread. A machine is the
    // machines plugin's kind: one a thread started is stopped and deleted with it.
    bb.add(resources.kind, { kind: "folder", label: "Folder" });
    bb.add(resources.kind, { kind: "thread", label: "Sub-thread" });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    const list = thread.doc(ListDoc);
    const context = { threadId };
    const kindOf = (kind: string): ResourceKind | null =>
      bb.find(resources.kind, kind);

    const all = async (): Promise<Resource[]> => {
      const { items, order } = await list.get();
      return order.flatMap((id) => {
        const item = items[id];
        if (item === undefined) return [];
        const { key: _key, ...resource } = item;
        return [resource];
      });
    };

    bb.add(threadHost.resources, {
      list: all,
      watch: async (listener) => (await list.watch?.(listener)) ?? (() => {}),
    });

    bb.implement(resources.list, async () => ({ resources: await all() }));

    bb.implement(resources.track, async (input, { caller }) => {
      const tracked = await list.update((state) => {
        const existing =
          input.key === undefined
            ? undefined
            : Object.values(state.items).find(
                (item) => item.kind === input.kind && item.key === input.key,
              );
        if (existing !== undefined) {
          // The same thing again: what is said about it is brought up to date.
          existing.title = input.title;
          if (input.detail !== undefined) existing.detail = input.detail;
          if (input.data !== undefined) existing.data = input.data;
          if (input.state !== undefined) existing.state = input.state;
          // A thing the thread made stays the thread's, however it is mentioned afterwards.
          if (input.ownership === "owned") existing.ownership = "owned";
          return { ...existing };
        }
        if (state.order.length >= MAX_RESOURCES) return undefined;
        const resource: Resource & { key?: string } = {
          id: randomId(),
          kind: input.kind,
          ownership: input.ownership ?? "referenced",
          title: input.title,
          ...(input.detail === undefined ? {} : { detail: input.detail }),
          data: (input.data ?? null) as Json,
          ...(input.state === undefined ? {} : { state: input.state }),
          addedBy: addedBy(caller),
          addedAt: bb.now(),
          ...(input.key === undefined ? {} : { key: input.key }),
        };
        state.items[resource.id] = resource;
        state.order.push(resource.id);
        return { ...resource };
      });
      if (tracked === undefined) {
        fail("conflict", `A thread can track at most ${MAX_RESOURCES} things`);
      }
      bb.emit(resources.changed, { threadId });
      const { key: _key, ...resource } = tracked!;
      return resource;
    });

    bb.implement(resources.untrack, async ({ resourceId }) => {
      const removed = await list.update((state) => {
        if (state.items[resourceId] === undefined) return false;
        delete state.items[resourceId];
        state.order = state.order.filter((id) => id !== resourceId);
        return true;
      });
      if (!removed) fail("not_found", "That is not on this thread's list");
      bb.emit(resources.changed, { threadId });
      return { ok: true as const };
    });

    bb.implement(resources.update, async (input) => {
      const updated = await list.update((state) => {
        const item = state.items[input.resourceId];
        if (item === undefined) return null;
        if (input.title !== undefined) item.title = input.title;
        if (input.detail !== undefined) item.detail = input.detail;
        if (input.data !== undefined) item.data = input.data;
        if (input.state !== undefined) item.state = input.state;
        const { key: _key, ...resource } = item;
        return { ...resource };
      });
      return updated;
    });

    bb.implement(resources.refresh, async ({ resourceId }) => {
      for (const resource of await all()) {
        if (resourceId !== undefined && resource.id !== resourceId) continue;
        const derive = kindOf(resource.kind)?.derive;
        if (derive === undefined) continue;
        try {
          const state = await derive(resource, context);
          if (state === undefined) continue;
          await list.update((doc) => {
            const item = doc.items[resource.id];
            if (item !== undefined) item.state = state;
          });
        } catch (error) {
          bb.log.warn("A resource could not be looked at again", {
            kind: resource.kind,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { resources: await all() };
    });

    bb.implement(resources.act, async ({ resourceId, action }) => {
      const resource = (await all()).find((one) => one.id === resourceId);
      if (resource === undefined)
        fail("not_found", "That is not on this thread's list");
      const kind = kindOf(resource!.kind);
      if (
        kind?.act === undefined ||
        !(kind.actions ?? []).some((one) => one.id === action)
      ) {
        fail("invalid", `There is no "${action}" for a ${resource!.kind}`);
      }
      const message = await kind!.act!(resource!, action, context);
      await bb.call(resources.refresh, { threadId, resourceId });
      return { message: message ?? null };
    });

    /** What this thread made that its kind can undo. */
    const undoable = async () =>
      (await all()).filter(
        (resource) =>
          resource.ownership === "owned" &&
          kindOf(resource.kind)?.cleanup !== undefined,
      );
    bb.implement(resources.owned, async () => ({
      resources: await undoable(),
    }));
    bb.implement(resources.cleanup, async () => {
      const cleaned: string[] = [];
      const failed: { title: string; reason: string }[] = [];
      for (const resource of await undoable()) {
        try {
          await kindOf(resource.kind)!.cleanup!(resource, context);
          await bb.call(resources.untrack, {
            threadId,
            resourceId: resource.id,
          });
          cleaned.push(resource.title);
        } catch (error) {
          // One that cannot be undone stays on the list, and the rest are still tried.
          failed.push({
            title: resource.title,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { cleaned, failed };
    });

    const text = (value: string) => ({
      output: [{ type: "text" as const, text: value }],
    });
    const describe = (resource: Resource) =>
      `- ${resource.id} [${resource.kind}, ${resource.ownership}] ${resource.title}${
        resource.detail === undefined ? "" : ` (${resource.detail})`
      }`;

    bb.agent.extend({
      sections: [
        section("resources", async () => {
          const tracked = await all().catch(() => []);
          return [
            "What you are working on is kept as a list on this thread, which the people in it see beside the conversation. What they can see of your work comes from that list: a tracked git worktree shows its diff, a tracked command shows its output. So anything you change that is not on the list is work nobody can see.",
            "Tools that make something put it on the list themselves. Use the `resources` tool to track anything else you are working on (a folder, a repository, a pull request) and to stop tracking what you are done with. Stopping does not delete the thing.",
            tracked.length === 0
              ? "Nothing is tracked yet."
              : `Tracked now:\n${tracked.map(describe).join("\n")}`,
          ].join("\n");
        }),
      ],
      tools: [
        defineTool({
          name: "resources",
          description:
            "See, add to or remove from the list of what this thread is working on, which people see beside the conversation.",
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("list"),
              Type.Literal("track"),
              Type.Literal("untrack"),
            ]),
            kind: Type.Optional(
              Type.String({
                description:
                  "For track: what it is. One of the kinds the deployment knows, such as folder, machine or thread; plugins add more.",
              }),
            ),
            title: Type.Optional(
              Type.String({ description: "For track: what to call it." }),
            ),
            detail: Type.Optional(
              Type.String({
                description: "For track: a line about it, such as a path.",
              }),
            ),
            machine: Type.Optional(
              Type.String({
                description: "For track: the machine it is on, by name.",
              }),
            ),
            path: Type.Optional(
              Type.String({ description: "For track: where it is." }),
            ),
            id: Type.Optional(
              Type.String({ description: "For untrack: the resource's id." }),
            ),
          }),
          replay: "safe",
          execute: async (args) => {
            if (args.action === "list") {
              const tracked = await all();
              return text(
                tracked.length === 0
                  ? "Nothing is tracked."
                  : tracked.map(describe).join("\n"),
              );
            }
            if (args.action === "untrack") {
              if (args.id === undefined)
                return { ...text("untrack needs an id"), isError: true };
              await bb.call(resources.untrack, {
                threadId,
                resourceId: args.id,
              });
              return text(`Stopped tracking ${args.id}.`);
            }
            if (args.kind === undefined || args.title === undefined) {
              return {
                ...text("track needs a kind and a title"),
                isError: true,
              };
            }
            if (kindOf(args.kind) === null) {
              const known = bb.read(resources.kind).map((kind) => kind.kind);
              return {
                ...text(
                  `There is no kind "${args.kind}". The kinds: ${known.join(", ")}.`,
                ),
                isError: true,
              };
            }
            const resource = await bb.call(resources.track, {
              threadId,
              kind: args.kind,
              title: args.title,
              ...(args.detail === undefined ? {} : { detail: args.detail }),
              data: {
                ...(args.machine === undefined
                  ? {}
                  : { machine: args.machine }),
                ...(args.path === undefined ? {} : { path: args.path }),
              },
              ...(args.path === undefined
                ? {}
                : { key: `${args.machine ?? ""}:${args.path}` }),
            });
            return text(`Tracking ${resource.id}: ${resource.title}.`);
          },
        }),
      ],
    });
  },
});
