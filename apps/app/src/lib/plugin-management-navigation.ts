import { pluginIdSchema } from "@bb/domain";
import type { NavigateFunction } from "react-router-dom";
import { getPluginDetailRoutePath } from "@/lib/route-paths";

export function openPluginManagement(
  navigate: NavigateFunction,
  pluginId: string,
  onNavigate?: (() => void) | null,
): void {
  const path = getPluginDetailRoutePath({
    pluginId: pluginIdSchema.parse(pluginId),
    view: "installed",
  });
  onNavigate?.();
  void navigate(path);
}
