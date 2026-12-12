import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CONSUMER_PATH = fileURLToPath(
  new URL("./strict-consumer.virtual.ts", import.meta.url),
);

const CONSUMER_SOURCE = `
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import * as zm from "zod/mini";
import { defineAppPlugin, defineService, stream, slots } from "@get-bb/plugin-sdk/next";
import { navigation, defineSlot } from "@get-bb/plugin-sdk/next/app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";

const tasks = defineService("tasks:data", {
  count: stream({ input: z.null(), output: z.number() }),
});
const items = defineSlot<{ id: string }>("tasks:items");
const app = defineAppPlugin({
  inject: { slots },
  remotes: { tasks },
  apply(ctx) {
    ctx.slots.register(navigation, {
      id: "tasks", path: "tasks", title: "Tasks", icon: "ListTodo", component: Page,
    });
    ctx.slots.register(items, { id: "link", component: ({ id }) => id.toUpperCase() });
  },
});
const useBB = createContextHook<typeof app>();
function Page(): string {
  const {remote} = useBB();
  const result = useObserve(remote.tasks.count);
  return result.status === "ready" ? result.data.toFixed() : "pending";
}

export const contract = defineRpcContract({
  classic: {
    input: z.object({ name: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
  mini: {
    input: zm.object({ name: zm.string() }),
    output: zm.object({ ok: zm.boolean() }),
  },
});
`;

function isConsumer(fileName: string): boolean {
  return resolve(fileName) === CONSUMER_PATH;
}

function consumerDiagnostics(compilerOptions: ts.CompilerOptions): string[] {
  const host = ts.createCompilerHost(compilerOptions);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (fileName) =>
    isConsumer(fileName) ? CONSUMER_SOURCE : readFile(fileName);
  host.fileExists = (fileName) => isConsumer(fileName) || fileExists(fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    isConsumer(fileName)
      ? ts.createSourceFile(fileName, CONSUMER_SOURCE, languageVersion)
      : getSourceFile(fileName, languageVersion, ...rest);
  const program = ts.createProgram([CONSUMER_PATH], compilerOptions, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    );
}

describe("published plugin SDK declarations in strict consumers", () => {
  it("accept zod contracts and typed React streams across subpaths under exactOptionalPropertyTypes", () => {
    expect(
      consumerDiagnostics({
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: true,
        noEmit: true,
        types: [],
      }),
    ).toEqual([]);
  }, 60_000);
});
