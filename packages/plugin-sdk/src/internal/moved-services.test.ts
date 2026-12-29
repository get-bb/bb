import { expect, it } from "vitest";
import { createFakeSdk } from "../testing/fake-sdk.js";
import { aiServiceClient } from "./system-services.js";
import { terminalService } from "./terminals.js";

function start<T>(
  open: (
    resolve: () => ReturnType<typeof createFakeSdk>["sdk"],
    signal: AbortSignal,
  ) => T,
) {
  const { sdk, harness } = createFakeSdk({ pluginId: "reader" });
  const lifetime = new AbortController();
  return {
    service: open(() => sdk, lifetime.signal),
    sdk: harness,
    stop: () => lifetime.abort(),
  };
}
const aborted = { name: "AbortError" };
const signal = expect.any(AbortSignal);

it("sends every terminal call to the session it names, and none after a stop", async () => {
  const { service: terminals, sdk, stop } = start(terminalService);
  const answers = {
    list: [],
    create: { id: "new", title: "demo" },
    get: { id: "old" },
    input: null,
    resize: null,
    rename: null,
    output: { nextSeq: 3, chunks: [], truncated: true },
    restart: { id: "replacement" },
    close: null,
  };
  for (const [name, answer] of Object.entries(answers))
    sdk.stub("terminals." + name, async () => answer);
  await expect(terminals.get(" ")).rejects.toThrow("resource id");
  expect(sdk.calls).toEqual([]);

  const scope = { kind: "thread" as const, threadId: "t" };
  const options = {
    scope: { ...scope, environmentId: "e" },
    cols: 80,
    rows: 24,
    start: { mode: "argv" as const, argv: ["echo", "ok"] },
  };
  const size = { terminalId: "other", cols: 121, rows: 42 };
  const caller = new AbortController();
  const page = { sinceSeq: 2, limitChunks: 3 };
  const read = () =>
    terminals.output("new", { ...page, signal: caller.signal });
  await terminals.list({ scope });
  expect(await terminals.create(options)).toEqual({
    id: "new",
    initial: answers.create,
  });
  await terminals.get("old");
  await terminals.input("new", { dataBase64: "YQ==" });
  await terminals.resize("new", size);
  await terminals.rename("new", "demo");
  expect(await read()).toBe(answers.output);
  expect(await terminals.restart("new")).toBe(answers.restart);
  await terminals.close("replacement", { mode: "if-clean" });
  const sent = [
    ["terminals.list", { scope, signal }],
    ["terminals.create", options],
    ["terminals.get", { terminalId: "old", signal }],
    ["terminals.input", { terminalId: "new", dataBase64: "YQ==" }],
    ["terminals.resize", { ...size, terminalId: "new" }],
    ["terminals.rename", { terminalId: "new", title: "demo" }],
    ["terminals.output", { terminalId: "new", ...page, signal }],
    ["terminals.restart", { terminalId: "new" }],
    ["terminals.close", { terminalId: "replacement", mode: "if-clean" }],
  ];
  expect(sdk.calls.map(({ path, args }) => [path, ...args])).toEqual(sent);

  caller.abort();
  await expect(read()).rejects.toMatchObject(aborted);
  stop();
  for (const call of [
    () => terminals.list({ scope }),
    () => terminals.create(options),
    () => terminals.restart("new"),
  ])
    await expect(call()).rejects.toMatchObject(aborted);
  expect(sdk.calls).toHaveLength(sent.length);
});

it("asks for helper models, and ends a transcription with its caller", async () => {
  const { service: ai, sdk, stop } = start(aiServiceClient);
  for (const name of [
    "aiServices",
    "setAiServiceSelection",
    "testAiService",
    "transcribeVoice",
  ])
    sdk.stub("system." + name, async () => ({}));
  const selection = { task: "voice", selection: { mode: "off" } } as const;
  const file = new Blob(["fixture"]);
  const caller = new AbortController();
  const transcribe = () => ai.transcribe({ file, signal: caller.signal });
  await ai.list();
  await ai.select(selection);
  await ai.test({ task: "thread-title" });
  await transcribe();
  expect(sdk.calls.map(({ path, args }) => [path, ...args])).toEqual([
    ["system.aiServices", { signal }],
    ["system.setAiServiceSelection", selection],
    ["system.testAiService", { task: "thread-title" }],
    ["system.transcribeVoice", { file, signal }],
  ]);
  caller.abort();
  await expect(transcribe()).rejects.toMatchObject(aborted);
  stop();
  await expect(ai.list()).rejects.toMatchObject(aborted);
  await expect(ai.select(selection)).rejects.toMatchObject(aborted);
  expect(sdk.calls).toHaveLength(4);
});
