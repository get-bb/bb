import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTasksContracts } from "./consumer.js";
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
  try {
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ private: true, type: "module" }),
    );
    const { node, tsc } = await installTasksContracts(cwd);
    expect(await readdir(join(cwd, "node_modules"))).not.toContain("react");
    const api = join(cwd, "node_modules/@get-bb/tasks-api");
    expect(await readdir(api)).not.toContain("src");
    expect((await readdir(join(api, "dist"))).sort()).toEqual([
      "index.d.ts",
      "index.js",
    ]);
    await writeFile(join(cwd, "reader.ts"), consumer);
    await node(
      tsc,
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
