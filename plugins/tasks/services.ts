import {
  Cli,
  Environments,
  Files,
  Hosts,
  Http,
  Mentions,
  Projects,
  Providers,
  Storage,
  System,
  Threads,
} from "@get-bb/plugin";
import { Plugins } from "@get-bb/plugin/experimental";
import type { ServerContext } from "@get-bb/plugin/server";

export const required = [
  Cli,
  Environments,
  Files,
  Hosts,
  Http,
  Mentions,
  Plugins,
  Projects,
  Providers,
  Storage,
  System,
  Threads,
] as const;

export interface TaskRef {
  id: string;
  projectId: string;
}

export interface TasksServices extends Omit<
  ServerContext<typeof required>,
  "provide"
> {
  refresh(tags: readonly string[]): void;
  changed(tasks: readonly TaskRef[], alsoRefresh?: readonly string[]): void;
}
export type PluginDatabase = ReturnType<TasksServices["storage"]["sqlite"]>;
export type ThreadRecord = Awaited<ReturnType<TasksServices["threads"]["get"]>>;
