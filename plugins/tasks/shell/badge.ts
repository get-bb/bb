import { useObserve } from "@get-bb/plugin/app";
import type { Badge } from "@get-bb/plugin/experimental-ui";
import { useTasksUi } from "./data.js";

export function useTasksBadge(): Badge | null {
  const snapshot = useObserve(useTasksUi().sidebarOpenTaskCount());
  const count = "data" in snapshot ? snapshot.data?.openTaskCount : undefined;
  if (!count) return null;
  return {
    count,
    label: count === 1 ? "1 open task" : `${count} open tasks`,
  };
}
