import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { hostToolchain, execHostFile } from "@bb/process-utils";
import { describeServices } from "@get-bb/plugin";
import { it, expect } from "vitest";
import { Tasks, TasksView } from "../src/index.js";

const consumer = `
import {describeServices,type SlotProps} from "@get-bb/plugin";
import {definePlugin} from "@get-bb/plugin/server";
import {Tasks,TasksView,type TaskSummary} from "@get-bb/tasks-api";

const reader=definePlugin({
  inject:[Tasks],
  apply(ctx){
    ctx.on("tasks/changed",async event=>{
      const task:TaskSummary|null=await ctx.tasks.get(event.id);
      if(event.kind==="moved")await ctx.tasks.list(event.previousProjectId,{limit:20});
      if(task)ctx.log.info(task.key);
    });
  },
});
type Row=SlotProps<typeof TasksView,"rowBadge">;
const row=(props:Row):string=>props.taskId;
if(!row||reader.services.inject[0].contract.id!=="tasks")throw Error("Wrong consumer");
console.log(JSON.stringify(describeServices({inject:[Tasks,TasksView]})));
`;

it("installs the contract alone and compiles an external reader against the published files", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bb-tasks-reader-"));
  const root = join(import.meta.dirname, "..");
  const plugin = join(root, "../plugin");
  const node = (...args: string[]) =>
    execHostFile(process.execPath, args, { cwd });
  const npm = (...args: string[]) =>
    node(
      hostToolchain.bundledNpmCli(),
      ...args,
      "--offline",
      "--cache",
      join(cwd, "cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
    );
  try {
    const packed = join(cwd, "pack");
    await mkdir(packed);
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ private: true, type: "module" }),
    );
    const folders = [root, plugin];
    for (const name of [
      "valibot",
      "@valibot/to-json-schema",
      "@standard-schema/spec",
    ]) {
      const out = join(cwd, "deps", name);
      await cp(join(plugin, "node_modules", name), out, {
        dereference: true,
        recursive: true,
        filter: (path) => basename(path) !== "node_modules",
      });
      folders.push(out);
    }
    await npm("pack", "--pack-destination", packed, ...folders);
    const files = await readdir(packed);
    expect(files).toHaveLength(folders.length);
    await npm(
      "install",
      "--strict-peer-deps",
      ...files.map((file) => join(packed, file)),
    );
    expect(await readdir(join(cwd, "node_modules"))).not.toContain("react");
    const api = join(cwd, "node_modules/@get-bb/tasks-api");
    expect(await readdir(api)).not.toContain("src");
    expect((await readdir(join(api, "dist"))).sort()).toEqual([
      "index.d.ts",
      "index.js",
    ]);
    await writeFile(join(cwd, "reader.ts"), consumer);
    await node(
      join(root, "node_modules/typescript/bin/tsc6"),
      "--strict",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "--noEmitOnError",
      "reader.ts",
    );
    const { stdout } = await node("reader.js");
    expect(JSON.parse(stdout)).toEqual(
      describeServices({ inject: [Tasks, TasksView] }),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}, 60000);
