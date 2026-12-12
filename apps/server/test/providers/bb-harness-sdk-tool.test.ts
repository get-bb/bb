import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  completedItems,
  FAST_ECHO,
  installBbHarness,
  scriptLine,
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  setToolMode,
  toolItems,
  toolLine,
  type ItemRow,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  getThread,
  storedRows,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const SLOW = 30_000;

describe("the bb SDK from a script of bb harness", () => {
  let harness: RunningTestServer;

  beforeEach(async () => {
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    setSeam(FAST_ECHO);
    await installBbHarness(harness);
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    await harness.close();
  });

  async function run(prompt: string): Promise<string> {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    return thread.id;
  }

  function tools(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId));
  }

  function script(threadId: string): ItemRow | undefined {
    return tools(threadId).find((item) => item.tool === "codemode");
  }

  function returned<T>(threadId: string): T {
    const text = String(script(threadId)?.result);
    const output = text.split("Output:\n")[1];
    if (output === undefined || !text.startsWith("Script completed")) {
      throw new Error(`the script did not complete: ${text}`);
    }
    try {
      return JSON.parse(output) as T;
    } catch {
      return output as T;
    }
  }

  async function failure(call: string): Promise<string> {
    const threadId = await run(
      scriptLine(
        `try { await tools.bb(${call}); return "no error"; } catch (error) { return String(error.message ?? error); }`,
      ),
    );
    return returned<string>(threadId);
  }

  it("E3: with no machine, a script reads bb by method name: its own ids, its project's threads, the plugins and the machines, each call a row under the script", async () => {
    const code = [
      `const me = await tools.bb({ method: "self" });`,
      `const listed = await tools.bb({ method: "threads.list", args: { projectId: me.projectId } });`,
      `const plugins = await tools.bb({ method: "plugins.list" });`,
      `const machines = await tools.bb({ method: "hosts.list", args: {} });`,
      `const mine = await tools.bb({ method: "threads.get", args: { threadId: me.threadId } });`,
      `return { me, threads: listed.map((thread) => thread.id), plugins: plugins.plugins.map((plugin) => plugin.id), machines, provider: mine.providerId };`,
    ].join("\n");
    const threadId = await run(scriptLine(code));

    expect(
      returned<{
        me: { threadId: string; projectId: string };
        threads: string[];
        plugins: string[];
        machines: unknown[];
        provider: string;
      }>(threadId),
    ).toEqual({
      me: { threadId, projectId: PERSONAL_PROJECT_ID },
      threads: [threadId],
      plugins: [BB_HARNESS_PLUGIN_ID],
      machines: [],
      provider: BB_HARNESS_PROVIDER_ID,
    });
    const rows = tools(threadId);
    expect(rows.map((row) => [row.tool, row.status])).toEqual([
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["codemode", "completed"],
    ]);
    expect(rows[1]).toMatchObject({
      type: "toolCall",
      arguments: {
        method: "threads.list",
        args: { projectId: PERSONAL_PROJECT_ID },
      },
      parentToolCallId: script(threadId)?.id,
    });
    expect(String(rows[1]?.result)).toContain(threadId);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
  }, 60_000);

  it("E3: a script writes with the owner's reach: it renames its thread, starts a thread under itself, sends it a message that is marked as sent by this thread, changes a plugin's setting, and deletes the thread it started", async () => {
    const code = [
      `const me = await tools.bb({ method: "self" });`,
      `await tools.bb({ method: "threads.update", args: { threadId: me.threadId, title: "Renamed by its own script" } });`,
      `const child = await tools.bb({ method: "threads.spawn", args: { projectId: me.projectId, providerId: "${BB_HARNESS_PROVIDER_ID}", prompt: "hello child", environment: { type: "project-default" }, parentThreadId: me.threadId } });`,
      `const waited = await tools.bb({ method: "threads.wait", args: { threadId: child.id, status: "idle", timeoutMs: 20000 } });`,
      `const sent = await tools.bb({ method: "threads.send", args: { threadId: child.id, mode: "auto", input: [{ type: "text", text: "from the script", mentions: [] }] } });`,
      `const setting = await tools.bb({ method: "plugins.updateSettings", args: { pluginId: "${BB_HARNESS_PLUGIN_ID}", values: { toolMode: "both" } } });`,
      `return { child: child.id, waited, parent: child.parentThreadId, sent: sent.delivery, mode: setting.values.toolMode };`,
    ].join("\n");
    const threadId = await run(scriptLine(code));
    const result = returned<{
      child: string;
      waited: unknown;
      parent: string;
      sent: string;
      mode: string;
    }>(threadId);

    expect(result).toMatchObject({
      parent: threadId,
      sent: "sent",
      mode: "both",
    });
    expect(
      (await api<{ title: string }>(harness, "GET", `/threads/${threadId}`))
        .title,
    ).toBe("Renamed by its own script");
    await waitForStatus(harness, result.child, "idle", SLOW);
    expect(JSON.stringify(storedRows(harness, result.child))).toContain(
      `[bb message from thread:${threadId}]\\n\\nfrom the script`,
    );
    const settings = await api<{ values: { toolMode: string } }>(
      harness,
      "GET",
      `/plugins/${BB_HARNESS_PLUGIN_ID}/settings`,
    );
    expect(settings.values.toolMode).toBe("both");

    const removed = await run(
      scriptLine(
        `await tools.bb({ method: "threads.delete", args: { threadId: "${result.child}", childThreadsConfirmed: true } });\nconst left = await tools.bb({ method: "threads.list", args: { projectId: "${PERSONAL_PROJECT_ID}", limit: 50 } });\nreturn left.map((thread) => thread.id);`,
      ),
    );
    expect(returned<string[]>(removed)).not.toContain(result.child);
    await expect(getThread(harness, result.child)).rejects.toThrow(/404/u);
  }, 120_000);

  it("E3: a script starts a thread under itself and writes to it the way the system prompt shows, naming no project, environment or mode, and asks for a method's arguments instead of reading a page", async () => {
    const code = [
      `const me = await tools.bb({ method: "self" });`,
      `const child = await tools.bb({ method: "threads.spawn", args: { parentThreadId: me.threadId, title: "The child", prompt: "hello child" } });`,
      `await tools.bb({ method: "threads.wait", args: { threadId: child.id, status: "idle", timeoutMs: 20000 } });`,
      `const sent = await tools.bb({ method: "threads.send", args: { threadId: child.id, prompt: "from the script" } });`,
      `const help = await tools.bb({ method: "help", args: "threads.output" });`,
      `return { child: child.id, parent: child.parentThreadId, project: child.projectId, provider: child.providerId, environment: child.environmentId, sent: sent.delivery, help };`,
    ].join("\n");
    const threadId = await run(scriptLine(code));
    const result = returned<{ child: string }>(threadId);

    expect(result).toEqual({
      child: expect.stringMatching(/^thr_/u),
      parent: threadId,
      project: PERSONAL_PROJECT_ID,
      provider: BB_HARNESS_PROVIDER_ID,
      environment: null,
      sent: "sent",
      help: "threads.output(args)\n\nargs:\n{\n  threadId: string;\n}\n\nReturns: ThreadOutputResponse",
    });
    await waitForStatus(harness, result.child, "idle", SLOW);
    expect(JSON.stringify(storedRows(harness, result.child))).toContain(
      `[bb message from thread:${threadId}]\\n\\nfrom the script`,
    );
    expect(tools(threadId).map((row) => [row.tool, row.status])).toEqual([
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["bb", "completed"],
      ["codemode", "completed"],
    ]);
  }, 120_000);

  it("E3: a wrong name, wrong arguments, a method no script can call and a refusal by the server each reject with a message the script can act on", async () => {
    expect(await failure(`{ method: "threads.output", args: {} }`)).toContain(
      "  - args.threadId: missing\nIt is threads.output(args: { ",
    );
    expect(await failure(`{ method: "threads.lst" }`)).toMatch(
      /There is no bb SDK method "threads\.lst"\. The nearest names are: threads\.list,.*The skill "bb-sdk" lists every name\./u,
    );
    const wrong = await failure(
      `{ method: "threads.get", args: { threadID: "x", includeArchived: "yes", signal: null } }`,
    );
    expect(wrong).toContain("The arguments of threads.get do not fit:");
    expect(wrong).toContain("args.threadId: missing");
    expect(wrong).toContain(
      "args.threadID: not a known field; did you mean threadId?",
    );
    expect(wrong).toContain("args.signal: leave it out");
    expect(wrong).toContain("It is threads.get(args: { ");
    expect(wrong).toContain(
      'The whole of it: await tools.bb({ method: "help", args: "threads.get" }).',
    );
    expect(
      await failure(
        `{ method: "threads.send", args: { threadId: "thr_x", mode: "soon", input: "hi" } }`,
      ),
    ).toMatch(
      /args\.input: expected an array, got a string[\s\S]*args\.mode: expected one of "auto", /u,
    );
    expect(
      await failure(
        `{ method: "subscribe", args: { event: "thread:changed" } }`,
      ),
    ).toMatch(
      /^subscribe cannot be called from a script\. It subscribes a callback to live events/u,
    );
    expect(
      await failure(
        `{ method: "projects.attachments.upload", args: { projectId: "p", clientFile: "abc", filename: "a.txt" } }`,
      ),
    ).toMatch(
      /^projects\.attachments\.upload cannot be called from a script\. It takes file bytes/u,
    );
    expect(
      await failure(
        `{ method: "threads.get", args: { threadId: "thr_missing" } }`,
      ),
    ).toMatch(/^threads\.get failed: HTTP 404: /u);
  }, 120_000);

  it("E3: the model cannot call the SDK tool itself, in any tool mode; only a script can", async () => {
    const direct = toolLine("bb", { method: "plugins.list" });
    for (const mode of ["code-only", "both", "direct"] as const) {
      await setToolMode(harness, mode);
      const rows = tools(await run(direct));
      expect(rows).toEqual([
        expect.objectContaining({ tool: "bb", status: "failed" }),
      ]);
      expect(String(rows[0]?.error)).toMatch(/not available/iu);
    }
    await setToolMode(harness, "both");
    const threadId = await run(
      scriptLine(
        `return (await tools.bb({ method: "plugins.list" })).plugins.length;`,
      ),
    );
    expect(returned<number>(threadId)).toBe(1);
  }, 120_000);
});
