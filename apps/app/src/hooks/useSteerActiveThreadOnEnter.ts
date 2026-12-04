import { defaultAppSettings } from "@bb/domain";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export function useSteerActiveThreadOnEnter(): boolean {
  const systemConfigQuery = useSystemConfig();
  return (
    systemConfigQuery.data?.generalSettings.steerActiveThreadOnEnter ??
    defaultAppSettings.steerActiveThreadOnEnter
  );
}
