import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { defineAgentDocument } from "../agent-document-contract.js";
import { agentDocuments } from "./agent-documents.js";
import {
  createEchoModels,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import { createServerHarness, type ServerHarness } from "./harness.js";

const model = { provider: ECHO_PROVIDER, modelId: ECHO_MODEL_ID };
const counter = defineAgentDocument({
  name: "counter",
  schema: z.strictObject({ count: z.int().nonnegative() }),
  initial: () => ({ count: 0 }),
});

let directory: string;
let server: ServerHarness;
let conversation: Conversation;
let controller: AbortController;

function open() {
  const echo = createEchoModels();
  return createServerHarness({
    directory,
    extensions: [],
    resolveModels: () => echo.models,
    onReport: () => {},
    onReopenedLate: () => {},
    log: () => {},
  });
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "agent-documents-"));
  controller = new AbortController();
  server = open();
  conversation = await server.ensureConversation("first", model);
});

afterEach(async () => {
  await server.close();
  rmSync(directory, { recursive: true, force: true });
});

it("persists the first read and subsequent changes across a harness restart", async () => {
  const initial = vi.fn(() => ({ title: "first" }));
  const title = defineAgentDocument({
    name: "title",
    schema: z.strictObject({ title: z.string() }),
    initial,
  });
  const docs = agentDocuments(conversation, controller.signal);
  await docs.read(title);
  await docs.update(counter, () => ({ count: 7 }));
  await server.close();

  server = open();
  const reopened = await server.ensureConversation("first", model);
  const recovered = agentDocuments(reopened, controller.signal);
  expect(await recovered.read(title)).toEqual({ title: "first" });
  expect(initial).toHaveBeenCalledTimes(1);
  expect(await recovered.read(counter)).toEqual({ count: 7 });
  const other = await server.ensureConversation("second", model);
  expect(await agentDocuments(other, controller.signal).read(counter)).toEqual({
    count: 0,
  });
});

it("serializes concurrent changes across independent tool contexts", async () => {
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      agentDocuments(conversation, controller.signal).update(
        counter,
        (current) => {
          expectTypeOf(current).toEqualTypeOf<{ count: number }>();
          return { count: current.count + 1 };
        },
      ),
    ),
  );
  expect(results.map(({ count }) => count).sort((a, b) => a - b)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
});

it("detaches initial values, reads, updater inputs and returned state", async () => {
  const seed = { items: ["one"] };
  const list = defineAgentDocument({
    name: "list",
    schema: z.strictObject({ items: z.array(z.string()) }),
    initial: () => seed,
  });
  const docs = agentDocuments(conversation, controller.signal);
  const read = await docs.read(list);
  read.items.push("two");
  expect(seed.items).toEqual(["one"]);
  seed.items.push("three");
  const saved = await docs.update(list, (current) => {
    current.items.push("four");
    return current;
  });
  saved.items.push("five");
  await expect(
    docs.update(list, (current) => {
      current.items.length = 0;
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  expect((await docs.read(list)).items).toEqual(["one", "four"]);
});

it("rejects invalid initial, updated and stored values without resetting state", async () => {
  const docs = agentDocuments(conversation, controller.signal);
  await expect(
    docs.read({ ...counter, initial: () => ({ count: -1 }) }),
  ).rejects.toThrow();
  await docs.update(counter, () => ({ count: 3 }));
  await expect(docs.update(counter, () => ({ count: -1 }))).rejects.toThrow();
  const incompatible = defineAgentDocument({
    name: "counter",
    schema: z.strictObject({ total: z.number() }),
    initial: () => ({ total: 0 }),
  });
  const overwrite = vi.fn(() => ({ total: 8 }));
  await expect(docs.update(incompatible, overwrite)).rejects.toThrow();
  expect(overwrite).not.toHaveBeenCalled();
  expect(await docs.read(counter)).toEqual({ count: 3 });
});

it("refuses non-JSON data, value-changing schemas and raw Pi names", async () => {
  const docs = agentDocuments(conversation, controller.signal);
  const data = defineAgentDocument({
    name: "data",
    schema: z.strictObject({ item: z.unknown() }),
    initial: () => ({ item: null }),
  });
  await expect(
    docs.update(data, () => ({ item: new Date() })),
  ).rejects.toThrow();
  const changing = defineAgentDocument({
    name: "changing",
    schema: z.strictObject({ n: z.number().transform((n) => n + 1) }),
    initial: () => ({ n: 0 }),
  });
  await expect(docs.read(changing)).rejects.toThrow(/without changing/);
  await expect(docs.read({ ...counter, name: "pi.agent" })).rejects.toThrow();
});

it("skips a queued updater when its tool is cancelled", async () => {
  const docs = agentDocuments(conversation, controller.signal);
  const change = vi.fn(() => ({ count: 1 }));
  const pending = docs.update(counter, change);
  controller.abort(new Error("cancelled"));
  await expect(pending).rejects.toThrow("cancelled");
  expect(change).not.toHaveBeenCalled();
});

it("rolls back on cancellation and rejects further calls on the same handle", async () => {
  const docs = agentDocuments(conversation, controller.signal);
  await docs.update(counter, () => ({ count: 2 }));
  await expect(
    docs.update(counter, () => {
      controller.abort(new Error("stopped"));
      return { count: 5 };
    }),
  ).rejects.toThrow("stopped");
  const change = vi.fn(() => ({ count: 10 }));
  await expect(docs.update(counter, change)).rejects.toThrow("stopped");
  await expect(docs.read(counter)).rejects.toThrow("stopped");
  expect(change).not.toHaveBeenCalled();
  const live = agentDocuments(conversation, new AbortController().signal);
  expect(await live.read(counter)).toEqual({ count: 2 });
});
