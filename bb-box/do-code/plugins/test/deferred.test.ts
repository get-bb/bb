import { definePlugin } from "@do-code/plugin";
import { defineTool, Type } from "@do-code/plugin/agent";
import type { ThreadState } from "@do-code/protocol";
import { keepLoaded, LOAD_TOOLS, summaryOf } from "@do-code/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Bb, callTool, deployment, newThread, settled, toolsOf } from "./helpers.ts";

/** Tools that are named in the prompt and described only once loaded. */
const DEFERRED = ["panel", "request_secret", "save_attachment", "schedule", "skill", "visual"];

describe("naming a deferred tool", () => {
  it("is its description to the first sentence, kept to one short line", () => {
    expect(summaryOf('Load and manage skills. "view" loads one.')).toBe("Load and manage skills");
    expect(summaryOf("Pin a page: `open` one")).toBe("Pin a page");
    const long = summaryOf(`Do ${"many things ".repeat(20)}now.`);
    expect(long.length).toBeLessThanOrEqual(110);
    expect(long.endsWith("…")).toBe(true);
  });

  it("keeps what was loaded when the mode's own tool comes and goes", () => {
    expect(keepLoaded(undefined, "plan", false)).toBeNull();
    expect(keepLoaded(undefined, "plan", true)).toEqual({ add: ["plan"] });
    expect(keepLoaded({ add: ["visual"] }, "plan", true)).toEqual({ add: ["visual", "plan"] });
    expect(keepLoaded({ add: ["visual", "plan"] }, "plan", false)).toEqual({ add: ["visual"] });
    expect(keepLoaded({ add: ["plan"] }, "plan", false)).toBeNull();
  });
});

/** Whether the test plugin's tool is deferred, as of the next time a thread is opened. */
let greetDeferred = false;
const greeter = definePlugin({
  manifest: {
    id: "greeter-deferred",
    name: "Greeter",
    description: "Says hello.",
  },
  server(bb) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "greet",
          description: "Greet someone.",
          parameters: Type.Object({ name: Type.String() }),
          ...(greetDeferred ? { deferred: true as const } : {}),
          execute: async (args) => ({ output: [{ type: "text", text: `Hello, ${args.name}` }] }),
        }),
      ],
    });
  },
});

describe("deferred tools in a thread", () => {
  let bb: Bb;
  let sent = 0;
  beforeAll(async () => {
    bb = await deployment({}, [greeter]);
  });
  afterAll(() => bb.close());

  /** What the echo model answers to a message, once the thread is at rest again. */
  const say = async (threadId: string, text: string): Promise<string> => {
    const before = (await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`))
      .messages.length;
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: `deferred-${++sent}`,
    });
    const state = await bb.follow(
      "sawyer",
      threadId,
      (next) => settled(next) && next.messages.length > before + 1,
    );
    return state.messages
      .at(-1)!
      .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  };
  const offered = async (threadId: string) =>
    (await say(threadId, "/tools")).replace("The tools offered: ", "").split(", ");

  it("are named in the prompt and not offered until loaded", async () => {
    const thread = await newThread(bb);
    const tools = await offered(thread.id);
    expect(tools).toContain(LOAD_TOOLS);
    expect(tools).toContain("bash");
    for (const name of DEFERRED) expect(tools).not.toContain(name);
    const prompt = await say(thread.id, "/prompt deferred-tools");
    expect(prompt).toContain(`first call \`${LOAD_TOOLS}\``);
    for (const name of DEFERRED) expect(prompt).toContain(`- ${name}: `);
    // The plan tool is the mode's to offer, and is not named.
    expect(prompt).not.toContain("- plan:");
    // The rules every page is held to are not there until a page tool is.
    expect(await say(thread.id, "/prompt page-style")).toContain('no section "page-style"');
  });

  it("is loaded, offered from the next call, and kept", async () => {
    const thread = await newThread(bb);
    const loaded = await callTool(bb, thread.id, LOAD_TOOLS, { names: ["schedule", "nothing"] });
    expect(loaded.call.status).toBe("done");
    expect(loaded.call.output).toContain("Loaded schedule");
    expect(loaded.call.output).toContain("Not tools that can be loaded here: nothing");
    const tools = await offered(thread.id);
    expect(tools).toContain("schedule");
    expect(tools).not.toContain("visual");
    // The list in the prompt does not change for it.
    expect(await say(thread.id, "/prompt deferred-tools")).toContain("- schedule: ");
    const again = await callTool(bb, thread.id, LOAD_TOOLS, { names: ["schedule"] });
    expect(again.call.output).toContain("Already available: schedule");
    const refused = await callTool(bb, thread.id, LOAD_TOOLS, { names: ["plan"] });
    expect(refused.call.status).toBe("error");
  });

  it("is loaded by the echo model before it calls one, and the page rules come with it", async () => {
    const thread = await newThread(bb);
    const { state, call } = await callTool(bb, thread.id, "visual", {
      title: "T",
      html: "<p>hi</p>",
    });
    expect(call.name).toBe("visual");
    expect(call.status).toBe("done");
    expect(toolsOf(state).map((part) => part.name)).toEqual([LOAD_TOOLS, "visual"]);
    const style = await say(thread.id, "/prompt page-style");
    expect(style).toContain("--success-surface");
    expect(style).toContain("no fetch");
  });

  it("stays loaded through plan mode and back", async () => {
    const thread = await newThread(bb);
    await callTool(bb, thread.id, LOAD_TOOLS, { names: ["visual"] });
    const configure = (interactionMode: string) =>
      bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}/agent`, { interactionMode });
    await configure("plan");
    const planning = await offered(thread.id);
    expect(planning).toEqual(expect.arrayContaining(["visual", "plan"]));
    await configure("default");
    const after = await offered(thread.id);
    expect(after).toContain("visual");
    expect(after).not.toContain("plan");
  });

  it("stays offered in a thread that called it before it was deferred", async () => {
    greetDeferred = false;
    const old = await newThread(bb);
    const called = await callTool(bb, old.id, "greet", { name: "Ada" });
    expect(toolsOf(called.state).map((part) => part.name)).toEqual(["greet"]);
    // A deploy later the tool is deferred: the thread is opened again with it so.
    greetDeferred = true;
    // Unloaded once it is idle, as a runtime would; a thread still finishing a run is not.
    for (let tries = 0; tries < 20; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await bb.evict();
    }
    try {
      expect(await offered(old.id)).toContain("greet");
      const fresh = await newThread(bb);
      expect(await offered(fresh.id)).not.toContain("greet");
      expect(await say(fresh.id, "/prompt deferred-tools")).toContain("- greet: Greet someone");
    } finally {
      greetDeferred = false;
    }
  });
});
