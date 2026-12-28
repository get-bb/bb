import {
  Cli,
  Environments,
  Files,
  Hosts,
  Http,
  Mentions,
  People,
  Projects,
  Providers,
  Storage,
  System,
  Threads,
} from "@get-bb/plugin";
import type { ServerContext } from "@get-bb/plugin/server";
import { PullRequestStatus } from "bb-plugin-bb--github-pr-status/contract";

export const required = [
  Cli,
  Environments,
  Files,
  Hosts,
  Http,
  Mentions,
  People,
  Plugins,
  Projects,
  Providers,
  Storage,
  System,
  Threads,
] as const;

export const optional = [PullRequestStatus] as const;

export interface TaskRef {
  id: string;
  projectId: string;
}

export interface TasksServices extends Omit<
  ServerContext<typeof required, readonly [], typeof optional>,
  "provide"
> {
  refresh(tags: readonly string[]): void;
  changed(tasks: readonly TaskRef[], alsoRefresh?: readonly string[]): void;
}
export type PluginDatabase = ReturnType<TasksServices["storage"]["sqlite"]>;
export type ThreadRecord = Awaited<ReturnType<TasksServices["threads"]["get"]>>;
