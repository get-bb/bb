import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Client, Live } from "@get-bb/plugin";
import { useObserve, useRefresh, useService } from "@get-bb/plugin/app";
import type { z } from "zod";
import { TASK_STATUSES, TasksUi, rpc } from "../shared/contract.js";
import type { TaskStatus } from "../shared/contract.js";
import type { MentionItem } from "../editor/extensions.js";
import { readQuerySnapshot, writeQuerySnapshot } from "./query-snapshot.js";

export type TasksClient = Client<typeof TasksUi, "app">;
export const useTasksUi = (): TasksClient => useService(TasksUi);

type TasksResult<Name extends keyof typeof rpc> = z.infer<
  (typeof rpc)[Name]["output"]
>;

export interface TasksQuery<T> {
  data: T | undefined;
  error: string | null;
  isLoading: boolean;
  refresh: () => void;
}

export function useTasksQuery<Result, T>(
  read: (api: TasksClient) => Live<Result> | undefined,
  select: (result: Result) => T,
): TasksQuery<T> {
  const value = read(useTasksUi());
  const snapshot = useObserve(value);
  const { refresh } = useRefresh();
  const result = snapshot && "data" in snapshot ? snapshot.data : undefined;
  const data = useMemo(
    () => (result === undefined ? undefined : select(result)),
    [result, select],
  );
  const latest = useRef(value);
  latest.current = value;
  return {
    data,
    error: snapshot?.status === "error" ? snapshot.error.message : null,
    isLoading: snapshot?.status === "loading",
    refresh: useCallback(() => {
      if (latest.current) void refresh(latest.current);
    }, [refresh]),
  };
}

function useSnapshotQuery<T>(
  name: string,
  schema: z.ZodType<T>,
  query: TasksQuery<T>,
): TasksQuery<T> {
  const [snapshot] = useState(() => readQuerySnapshot(name, schema));
  useEffect(() => {
    if (query.data !== undefined) writeQuerySnapshot(name, query.data);
  }, [name, query.data]);
  return query.data === undefined ? { ...query, data: snapshot } : query;
}

export const OPEN_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => status !== "done" && status !== "canceled",
);

export const CLOSED_TASK_STATUSES: readonly TaskStatus[] = ["done", "canceled"];

export const selectTasks = (result: TasksResult<"listAllTasks">) =>
  result.tasks;
export const selectTask = (result: TasksResult<"getTask">) => result.task;
export const selectLabels = (result: TasksResult<"listLabels">) =>
  result.labels;
export const selectCards = (result: TasksResult<"listTaskCardMeta">) =>
  result.cards;
export const selectProjects = (result: TasksResult<"listProjects">) =>
  result.projects;
export const selectPresets = (result: TasksResult<"listPresets">) =>
  result.presets;
export const selectMachines = (result: TasksResult<"listMachines">) =>
  result.machines;
export const selectBbProjects = (result: TasksResult<"listBbProjects">) =>
  result.bbProjects;
const selectFolders = (result: TasksResult<"listFolders">) => result.folders;
const selectSummary = (result: TasksResult<"sidebarSummary">) =>
  result.projects;

export function useFolders() {
  return useSnapshotQuery(
    "folders",
    rpc.listFolders.output.shape.folders,
    useTasksQuery((api) => api.listFolders(), selectFolders),
  );
}

export function useProjects() {
  return useSnapshotQuery(
    "projects",
    rpc.listProjects.output.shape.projects,
    useTasksQuery((api) => api.listProjects({}), selectProjects),
  );
}

export function usePresets() {
  return useTasksQuery((api) => api.listPresets(), selectPresets);
}

export function useSidebarSummary() {
  return useSnapshotQuery(
    "sidebar-summary",
    rpc.sidebarSummary.output.shape.projects,
    useTasksQuery((api) => api.sidebarSummary(), selectSummary),
  );
}

export function useMentionItems() {
  const api = useTasksUi();
  return useCallback(
    async (query: string): Promise<MentionItem[]> => {
      const trimmed = query.trim();
      const [taskResult, threadResult] = await Promise.all([
        api.listTasks({
          ...(trimmed ? { search: trimmed } : {}),
          limit: 8,
        }),
        api
          .searchThreads({ query: trimmed, limit: 5 })
          .catch(() => ({ threads: [] })),
      ]);
      return [
        ...taskResult.tasks.slice(0, 8).map((task) => ({
          type: "task" as const,
          id: task.id,
          key: task.key,
          title: task.title,
        })),
        ...threadResult.threads.map((thread) => ({
          type: "thread" as const,
          id: thread.id,
          title: thread.title,
        })),
      ];
    },
    [api],
  );
}

export function useActiveTasks() {
  return useTasksQuery(
    (api) => api.listAllTasks({ activeOnly: true }),
    selectTasks,
  );
}
