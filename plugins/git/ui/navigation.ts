import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";

export function useGitNavigation() {
  return useService(Navigate);
}
