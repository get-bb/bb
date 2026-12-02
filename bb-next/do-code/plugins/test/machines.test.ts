import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { definePlugin, type ServerApi } from "@do-code/plugin";
import { defineTool, Type } from "@do-code/plugin/agent";
import { type Machine, type MachineKind, machines } from "../machines/contract.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

/** A plugin that reads and writes a file through the computer capability, as any plugin would. */
const files = definePlugin({
  manifest: { id: "files-under-test" },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
    bb.agent.extend({
      tools: [
        defineTool({
          name: "file_text",
          description: "Read a file",
          parameters: Type.Object({ path: Type.String() }),
          execute: async ({ path }) =>
            text(
              (await bb.call(machines.readFile, { threadId: thread.id, path })).text ?? "(none)",
            ),
        }),
        defineTool({
          name: "file_media",
          description: "Read a picture",
          parameters: Type.Object({ path: Type.String() }),
          execute: async ({ path }) =>
            text(JSON.stringify(await bb.call(machines.readMedia, { threadId: thread.id, path }))),
        }),
        defineTool({
          name: "file_put",
          description: "Write a file",
          parameters: Type.Object({ path: Type.String(), text: Type.String() }),
          execute: async (input) => {
            await bb.call(machines.writeFile, { threadId: thread.id, ...input });
            return text("ok");
          },
        }),
      ],
    });
  },
});

describe("the built-in shell", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment();
  });
  afterAll(() => bb.close());

  it("gives every thread a shell of its own, whose files stay with the thread", async () => {
    const first = await newThread(bb);
    const second = await newThread(bb);
    const wrote = await callTool(bb, first.id, "bash", {
      command: "echo from-the-first > note.txt && cat note.txt",
    });
    expect(wrote.call.status).toBe("done");
    expect(wrote.call.output).toContain("from-the-first");
    // The file tools see what the shell wrote.
    const read = await callTool(bb, first.id, "read", { path: "note.txt" });
    expect(read.call.output).toContain("from-the-first");
    // Another thread has another shell.
    const other = await callTool(bb, second.id, "bash", { command: "cat note.txt || echo none" });
    expect(other.call.output).toContain("none");
  });

  it("says what kinds of machine the deployment offers", async () => {
    const { kinds, default: fallback } = await bb.api<{ kinds: MachineKind[]; default: string }>(
      "sawyer",
      "GET",
      "/api/v1/machines/kinds",
    );
    expect(fallback).toBe("just-bash");
    expect(kinds.map((kind) => kind.id)).toEqual(["just-bash"]);
    // A shell that is one thread's alone cannot be added to a workspace.
    const response = await bb.request("sawyer", "POST", "/api/v1/machines", { kind: "just-bash" });
    expect(response.status).toBe(400);
    // Which is said beside the kind, so that nobody is offered it.
    expect(kinds[0]).toMatchObject({ id: "just-bash", addable: false });
  });

  it("lets a workspace's admins choose where its threads' own sandboxes come from", async () => {
    await bb.person("maya");
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Shellless",
    });
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    );
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)!}/accept`,
    );
    const choose = (user: string, kind: string | null) =>
      bb.request(user, "PUT", "/api/v1/machines/default", { workspaceId: team.id, kind });
    const chosen = async (user: string) =>
      bb.api<{ default: string; deploymentDefault: string }>(
        user,
        "GET",
        `/api/v1/machines/kinds?workspaceId=${team.id}`,
      );
    expect((await choose("maya", "none")).status).toBe(403);
    expect((await choose("sawyer", "no-such-kind")).status).toBe(400);
    expect((await choose("sawyer", "none")).status).toBe(200);
    expect(await chosen("maya")).toMatchObject({ default: "none", deploymentDefault: "just-bash" });
    // A thread of that workspace is no longer given a sandbox; one of another still is.
    const there = await newThread(bb, "maya", { workspaceId: team.id });
    const none = await callTool(bb, there.id, "bash", { command: "echo there" }, "maya");
    expect(none.call.status).toBe("error");
    const home = await newThread(bb, "maya");
    const ran = await callTool(bb, home.id, "bash", { command: "echo home" }, "maya");
    expect(ran.call.output).toContain("home");
    // Null gives the choice back to the deployment.
    expect((await choose("sawyer", null)).status).toBe(200);
    expect((await chosen("sawyer")).default).toBe("just-bash");
    const again = await newThread(bb, "maya", { workspaceId: team.id });
    const back = await callTool(bb, again.id, "bash", { command: "echo back" }, "maya");
    expect(back.call.output).toContain("back");
  });
});

describe("a machine with real programs", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [files]);
  });
  afterAll(() => bb.close());

  it("gives a workspace one machine, which its threads share", async () => {
    const first = await newThread(bb);
    const second = await newThread(bb);
    const made = await callTool(bb, first.id, "bash", {
      command: "git init -q repo && cd repo && git rev-parse --is-inside-work-tree",
    });
    expect(made.call.output).toContain("true");
    // The other thread works on the same machine, so it finds the repository there.
    const seen = await callTool(bb, second.id, "bash", { command: "ls -d repo/.git" });
    expect(seen.call.output).toContain("repo/.git");
    const { machines } = await bb.api<{ machines: Machine[] }>("sawyer", "GET", "/api/v1/machines");
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ name: "machine", kind: "local", personal: false });
  });

  it("takes a path that does not start at the root from where the thread works", async () => {
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "bash", { command: "mkdir -p rel && echo five > rel/in.txt" });
    const read = async (path: string) =>
      (await callTool(bb, thread.id, "file_text", { path })).call.output;
    expect(await read("rel/in.txt")).toBe("five\n");
    expect(await read("~/rel/in.txt")).toBe("five\n");
    await callTool(bb, thread.id, "file_put", { path: "rel/out.txt", text: "written" });
    const shown = await callTool(bb, thread.id, "bash", { command: "cat rel/out.txt" });
    expect(shown.call.output).toContain("written");
  });

  it("reads a picture as its bytes, and nothing that is not named as one", async () => {
    const thread = await newThread(bb);
    // The first bytes of a PNG: not text, so `readFile` has none of it.
    await callTool(bb, thread.id, "bash", {
      command:
        "mkdir -p shots && printf '\\211PNG\\r\\n\\032\\n\\000\\001' > shots/one.png && cp shots/one.png shots/one.bin",
    });
    const media = async (path: string) =>
      JSON.parse((await callTool(bb, thread.id, "file_media", { path })).call.output as string) as {
        data: string | null;
        mimeType?: string;
      };
    const read = await media("shots/one.png");
    expect(read.mimeType).toBe("image/png");
    expect([...Buffer.from(read.data!, "base64")]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 1,
    ]);
    expect(await media("shots/none.png")).toEqual({ data: null });
    expect(await media("shots/one.bin")).toEqual({ data: null });
  });

  it("runs a call on the machine it names, and says so when there is none by that name", async () => {
    const added = await bb.api<Machine>("sawyer", "POST", "/api/v1/machines", {
      kind: "local",
      name: "builder",
    });
    expect(added.name).toBe("builder");
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "bash", {
      command: "echo on-builder > where.txt",
      machine: "builder",
    });
    const there = await callTool(bb, thread.id, "bash", {
      command: "cat where.txt",
      machine: "builder",
    });
    expect(there.call.output).toContain("on-builder");
    // Without a name the call runs on the machine the thread is working on, which is the first.
    const here = await callTool(bb, thread.id, "bash", {
      command: "cat where.txt || echo not-here",
    });
    expect(here.call.output).toContain("not-here");
    const missing = await callTool(bb, thread.id, "bash", { command: "true", machine: "nowhere" });
    expect(missing.call.status).toBe("error");
    expect(missing.call.output).toContain('no machine called "nowhere"');

    // Deleting it deletes it at its provider, and the thread can no longer name it.
    await bb.api("sawyer", "DELETE", `/api/v1/machines/${added.id}`);
    await new Promise((resolve) => setTimeout(resolve, 5_100));
    const gone = await callTool(bb, thread.id, "bash", { command: "true", machine: "builder" });
    expect(gone.call.status).toBe("error");
  });
});
