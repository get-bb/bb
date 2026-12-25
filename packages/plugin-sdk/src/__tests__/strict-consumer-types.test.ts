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
import { definePlugin, defineService, local,remote,state } from "@get-bb/plugin-sdk/next";
import { sidebarFooter, composerCommand, composerCustomization, messageDirective, codeFenceRenderer, command, threadAction, navigation, defineSlot } from "@get-bb/plugin-sdk/next/app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";

declare module "@get-bb/plugin-sdk/next" {
  interface Events {
    "local/request"(n:number): Promise<number>;
    "local/handle"(n:number): false | undefined;
  }
}
definePlugin({apply(ctx){
  const id:string=ctx.pluginId;
  const stop=ctx.on("plugin/install",async()=>{}, {signal:ctx.signal});
  stop();
  ctx.once("plugin/install",()=>{});
  // @ts-expect-error
  ctx.pluginId="other";
  // @ts-expect-error
  ctx.on("plugin/install",(event:string)=>{});
  // @ts-expect-error
  ctx.emit("plugin/install",null);
}});
// @ts-expect-error
definePlugin({inject:["status"],apply(){}});
definePlugin({runtime:"app",apply(ctx){
  // @ts-expect-error
  ctx.on("plugin/install",()=>{});
}});
const tasks = defineService("tasks:data", {
  read:remote({input:z.number(),output:z.string()}),
  hidden:local<()=>Promise<void>>(),
  count: state({ input: z.null(), output: z.number() }),
},{events:{changed:z.number()}});
const source=defineService("metrics.v1",{read:tasks.methods.read});
// @ts-expect-error
defineService("metrics.v1",{data:tasks.methods.hidden});
// @ts-expect-error
definePlugin({remotes:{tasks},apply(){}});
// @ts-expect-error
definePlugin({inject:[source],apply(){}});
definePlugin({async apply(ctx){
  const owners=await ctx.discover(source);
  const result:string=await owners[0]!.read(1);
  const clients=await ctx.discover(tasks,{by:"count"});
  const n:number=await clients[0]!.count();
  const name:string=clients[0]!.displayName;
  const rpc=ctx.remote.connect(tasks);
  // @ts-expect-error
  rpc.hidden();
  // @ts-expect-error
  clients[0]!.hidden();
  // @ts-expect-error
  owners[0]!.read("invalid");
  // @ts-expect-error
  ctx.remote.connect(source);
  // @ts-expect-error
  ctx.remote.discover(tasks,"read");
  // @ts-expect-error
  ctx.discover(tasks,{by:"hidden"});
  // @ts-expect-error
  ctx.discover(tasks);
  // @ts-expect-error
  ctx.discover(defineService("a:b",{hidden:tasks.methods.hidden}));
}});
definePlugin({inject:["storage"],apply(ctx){
  const stop=ctx.inject([tasks],child=>{
    child.once("data/changed",async id=>{await child.data.read(id)});
    // @ts-expect-error
    child.storage.kv;
    // @ts-expect-error
    child.emit("data/changed",1);
    // @ts-expect-error
    child.on("plugin/install",()=>{});
    // @ts-expect-error
    child.data.read("oops");
    return ()=>{};
  });
  stop();
  ctx.inject({items:tasks},child=>{child.items.read(1)});
  // @ts-expect-error
  ctx.inject(["legacy"],()=>{});
  // @ts-expect-error
  ctx.inject([tasks],async ()=>{});
  // @ts-expect-error
  ctx.data.read(1);
}});
const listener=definePlugin({
  runtime:"shared",inject:[tasks],
  apply(ctx,report:(message:string)=>void){
    ctx.once("data/changed",async id=>report(await ctx.data.read(id)));
    // @ts-expect-error
    ctx.data.hidden();
    // @ts-expect-error
    ctx.data.count();
    // @ts-expect-error
    ctx.storage.kv;
    // @ts-expect-error
    ctx.emit("data/changed",1);
  }
});
definePlugin({inject:[tasks],apply(ctx){
  ctx.use(listener,()=>{});
  ctx.on("local/request",async n=>n+1);
  ctx.bail("local/handle",1);
  // @ts-expect-error
  ctx.bail("local/request",1);
  // @ts-expect-error
  ctx.emit("data/changed",2);
  // @ts-expect-error
  ctx.on("host/changed",()=>{});
  // @ts-expect-error
  ctx.use(listener,42);
}});
definePlugin({provides:{tasks},apply(ctx){
  ctx.emit("tasks/changed",2);
  // @ts-expect-error
  ctx.emit("tasks/changed","2");
  // @ts-expect-error
  ctx.use(listener,()=>{});
}});
// @ts-expect-error
definePlugin({runtime:"app",inject:["storage"],apply(){}});
const items = defineSlot<{ id: string }>("tasks:items");
const app = definePlugin({
  runtime:"app",inject:["slots",tasks],
  apply(ctx) {
    ctx.use(listener,()=>{});
    // @ts-expect-error
    ctx.data.hidden();
    // @ts-expect-error
    ctx.emit("data/changed",1);
    // @ts-expect-error
    ctx.on("data/unknown",()=>{});
    const footer = ctx.slots.register(sidebarFooter, {
      kind:"disclosure", id:"notes", label:"Notes", icon:"Settings", component: ({dismiss}) => { void dismiss; return null; },
    });
    footer.toggle();
    const button = ctx.slots.register(sidebarFooter, {
      kind:"action", id:"details", label:"Details", icon:"Settings", onActivate(input) {
        input.openPluginDetails();
        // @ts-expect-error
        input.sdk;
      },
    });
    // @ts-expect-error
    button.open();
    ctx.slots.register(composerCommand, {
      id:"find", title:"Find", run(input) {
        input.composer.openPopup("find");
        // @ts-expect-error
        input.sdk;
        // @ts-expect-error
        input.composer.experimental_openPopup("search");
      },
    });
    ctx.slots.register(composerCustomization, {
      id:"add", plusMenu:[{id:"add", label:"Add", run: ({composer})=>composer.replace(draft=>draft)}],
    });
    ctx.slots.register(messageDirective, {
      id:"card", component: ({ attributes, source }) => attributes.title ?? source,
    });
    ctx.slots.register(codeFenceRenderer, {
      id:"block", languages:["demo"], component: ({ status, code }) => status === "closed" ? code : null,
    });
    ctx.slots.register(command, {
      id:"open", title:"Open", keyScope:"pluginPage",
      run(input) {
        input.panel.close();
        // @ts-expect-error
        input.sdk;
      },
    });
    ctx.slots.register(threadAction, {
      id:"open", title:"Open", group:"links", icon:"Bell",
      useData: ({ threads }) => new Set(threads.map(thread => thread.id)),
      item(input) {
        input.data.has(input.thread.id);
        // @ts-expect-error
        input.sdk;
        return null;
      },
      bulkItem({data, threads}) {
        for (const thread of threads) data.has(thread.id);
        // @ts-expect-error
        data.has(42);
        return null;
      },
    });
    ctx.slots.register(navigation, {
      id: "tasks", path: "tasks", title: "Tasks", icon: "ListTodo", component: Page,
    });
    ctx.slots.register(items, { id: "link", component: ({ id }) => id.toUpperCase() });
  },
});
const useBB = createContextHook<typeof app>();
function Page(): string {
  const {data} = useBB();
  const result = useObserve(data.count());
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
        skipLibCheck: false,
        noEmit: true,
        types: [],
      }),
    ).toEqual([]);
  }, 60_000);
});
