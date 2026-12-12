import { expect, it } from "vitest";
import {
  testFactory,
  defineComponent,
  terminals,
  type Terminals,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("binds terminal operations to the returned session and leaves user sessions alive on disposal", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "shells" });
  const { sdk } = harness;
  let sessions: Terminals | undefined;
  await testFactory(
    defineComponent({
      inject: { sessions: terminals },
      apply(ctx) {
        sessions = ctx.sessions;
        expect(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("terminals");
      },
    }),
  )(bb);
  if (!sessions) throw new Error("Missing terminals");
  expect(() => sessions?.byId(" ")).toThrow();
  const previous = sessions.byId("existing");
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
  expect(ref.initial).toEqual(initial);
  await previous.get();
  await ref.input({ dataBase64: "YQ==" });
  const resize = { terminalId: "other", cols: 121, rows: 42 };
  await ref.resize(resize);
  await ref.rename("demo");
  const caller = new AbortController();
  expect(
    await ref.output({ sinceSeq: 2, limitChunks: 3, signal: caller.signal }),
  ).toEqual(output);
  caller.abort();
  expect(sdk.calls.at(-1)?.args[0]).toMatchObject({
    signal: { aborted: true },
  });
  await expect(ref.output({ signal: caller.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  const replacement = await ref.restart();
  expect(ref.id).toBe("new");
  expect(replacement.id).toBe("replacement");
  await sessions.byId(replacement.id).close({ mode: "if-clean" });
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
  await expect(previous.restart()).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(9);
});
