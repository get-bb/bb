import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { executeProgram, programCall } from "./agent-program.js";
import { createScriptWorkers } from "./code-mode.js";
import { createEchoModels } from "./echo-model.js";
import { createServerHarness, PI_CONTEXT } from "./harness.js";
import { waitTool } from "./tools.js";

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bb-program-"));
  const echo = createEchoModels();
  const ext = {
    name: "test.program",
    tools: [waitTool.tool],
    tasks: [programCall],
  };
  const server = createServerHarness({
    directory,
    extensions: [ext],
    resolveModels: () => echo.models,
    onReport: () => {},
    onReopenedLate: () => {},
    log: () => {},
  });
  onTestFinished(async () => {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const threadId = "thr_program";
  const conversation = await server.ensureConversation(threadId, {
    provider: "echo",
    modelId: "echo-1",
  });
  await conversation.configure({ extensions: [ext] }, PI_CONTEXT);
  const abort = new AbortController();
  const workers = createScriptWorkers(() => 1);
  const check = vi.fn(async () => {});
  const run = (
    code: string,
    store: Record<string, unknown> = {},
    names = ["wait"],
    fixtures?: Record<string, unknown>,
  ) =>
    executeProgram({
      server,
      threadId,
      program: { code, signal: abort.signal, store, fixtures },
      signal: new AbortController().signal,
      workers,
      names,
      check,
      forget: () => {},
    });
  return { run, conversation, abort, workers, check };
}
it("calls a real tool without a transcript entry and returns only successful private store changes", async () => {
  const { run, conversation } = await setup();
  const before = await conversation.context(PI_CONTEXT);
  const saved = { round: 1, remove: true };
  const result = await run(
    'await tools.wait({seconds:0}); store("round", load("round")+1); store("remove",undefined); return load("round")',
    saved,
  );
  expect(result).toEqual({ store: { round: 2 }, value: 2 });
  expect(saved).toEqual({ round: 1, remove: true });
  expect(await conversation.context(PI_CONTEXT)).toEqual(before);
  expect((await run('return load("round")')).value).toBeUndefined();
  await expect(
    run('store("round",10); throw Error("broken")', saved),
  ).rejects.toThrow("broken");
  expect(saved.round).toBe(1);
});
it("honors tool selection, schema validation, worker capacity and live denial", async () => {
  const { run, workers, check } = await setup();
  const release = workers.acquire();
  await expect(run("return 1")).rejects.toThrow();
  release();
  await expect(run("await tools.wait({seconds:0})", {}, [])).rejects.toThrow();
  await expect(run("await tools.wait({seconds:'wrong'})")).rejects.toThrow();
  check.mockRejectedValueOnce(new Error("access revoked"));
  await expect(run("await tools.wait({seconds:0})")).rejects.toThrow(
    "access revoked",
  );
});
it("aborts a nested call and discards partial state", async () => {
  const { run, abort, check } = await setup();
  const pending = run('store("dirty",true); await tools.wait({seconds:30})');
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(check).toHaveBeenCalled());
  abort.abort();
  await rejected;
});

it("fixture runs never fall through to a real call, even for missing fixtures", async () => {
  const { run, check } = await setup();
  const code = "return await tools.wait({seconds:30})";
  expect((await run(code, {}, ["wait"], { wait: "mock" })).value).toBe("mock");
  expect(check).toHaveBeenCalledTimes(1);
  await expect(run(code, {}, ["wait"], {})).rejects.toThrow("Missing fixture");
  expect(check).toHaveBeenCalledTimes(1);
});
