import { expect, it } from "vitest";
import {
  testFactory,
  definePlugin,
  terminals,
  type Terminals,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("routes terminal operations to the specified session and leaves user sessions alive on disposal", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "shells" });
  const { sdk } = harness;
  let sessions: Terminals | undefined;
  await testFactory(
    definePlugin({
      inject: { sessions: terminals },
      apply(ctx) {
        sessions = ctx.sessions;
        expect(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("terminals");
      },
    }),
  )(bb);
  if (!sessions) throw new Error("Missing terminals");
  await expect(sessions.get(" ")).rejects.toThrow();

  expect(sdk.calls).toHaveLength(0);
  const initial = { id: "new", title: "demo" };
  for (const method of [
    "create",
    "list",
    "get",
    "input",
    "resize",
    "rename",
    "close",
  ])
    sdk.stub("terminals." + method, async () => initial);
  sdk.stub("terminals.restart", async () => ({
    ...initial,
    id: "replacement",
  }));
  const output = { nextSeq: 3, chunks: [], truncated: true };
  sdk.stub("terminals.output", async () => output);
  const scope = { kind: "thread" as const, threadId: "t" };
  await sessions.list({ scope });
  const options = {
    scope: { ...scope, environmentId: "e" },
    cols: 80,
    rows: 24,
    start: { mode: "argv" as const, argv: ["echo", "ok"] },
  };
  const ref = await sessions.create(options);
  expect(ref).toEqual({ id: initial.id, initial });
  expect(sessions).not.toHaveProperty("byId");
  await sessions.get("existing");
  await sessions.input(ref.id, { dataBase64: "YQ==" });
  const resize = { terminalId: "other", cols: 121, rows: 42 };
  await sessions.resize(ref.id, resize);
  await sessions.rename(ref.id, "demo");
  const caller = new AbortController();
  expect(
    await sessions.output(ref.id, {
      sinceSeq: 2,
      limitChunks: 3,
      signal: caller.signal,
    }),
  ).toEqual(output);
  caller.abort();
  expect(sdk.calls.at(-1)?.args[0]).toMatchObject({
    signal: { aborted: true },
  });
  await expect(
    sessions.output(ref.id, { signal: caller.signal }),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  const replacement = await sessions.restart(ref.id);
  expect(ref.id).toBe("new");
  expect(replacement.id).toBe("replacement");
  await sessions.close(replacement.id, { mode: "if-clean" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { scope },
    options,
    { terminalId: "existing" },
    { terminalId: "new", dataBase64: "YQ==" },
    { ...resize, terminalId: "new" },
    { terminalId: "new", title: "demo" },
    { terminalId: "new", sinceSeq: 2, limitChunks: 3 },
    { terminalId: "new" },
    { terminalId: "replacement", mode: "if-clean" },
  ]);
  await harness.dispose();
  await expect(sessions.restart("existing")).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(9);
});
