import { QueryClient, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useEvent, useService } from "@get-bb/plugin/app";
import { Automations } from "./src/contract.js";
import type { AutomationDetailReadResult } from "./src/schemas";

export const PANEL_PATH = "automations";

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface DetailRoute {
  projectId: string;
  automationId: string;
}

export interface ParsedDetailRoute {
  route: DetailRoute;
  editing: boolean;
}

export function parseSubPath(subPath: string): ParsedDetailRoute | null {
  const parts = subPath.split("/").filter((p) => p.length > 0);
  if (parts.length === 2 || (parts.length === 3 && parts[2] === "edit")) {
    return {
      route: { projectId: parts[0], automationId: parts[1] },
      editing: parts[2] === "edit",
    };
  }
  return null;
}

export const automationQueryClient = new QueryClient();

export function useAutomation(route: DetailRoute | null): {
  automation: AutomationDetailReadResult | null;
  error: string | null;
  refetch: () => void;
} {
  const automations = useService(Automations);
  const projectId = route?.projectId ?? null;
  const automationId = route?.automationId ?? null;
  const queryKey = useMemo(
    () => ["automation", projectId, automationId],
    [projectId, automationId],
  );
  const query = useQuery(
    {
      queryKey,
      queryFn: () => {
        if (!route) throw new Error("Automation route required");
        return automations.get(route);
      },
      enabled: route !== null,
      staleTime: 30_000,
      retry: false,
    },
    automationQueryClient,
  );
  useEvent(Automations, "changed", (signal) => {
    if (signal.projectId === projectId) {
      void automationQueryClient.invalidateQueries(
        { queryKey },
        { cancelRefetch: false },
      );
    }
  });
  return {
    automation: query.data ?? null,
    error: query.error ? errorText(query.error) : null,
    refetch: () => {
      void query.refetch();
    },
  };
}
