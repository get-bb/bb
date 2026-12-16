import { getAiServiceSelections, setAiServiceSelection } from "@bb/db";
import type {
  SetAiServiceSelectionRequest,
  SystemAiServicesResponse,
} from "@bb/server-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  aiServiceTasks,
} from "./ai-service-registry.js";
import { orderedAiServices } from "./ai-tasks.js";

type ReadDeps = Pick<LoggedWorkSessionDeps, "aiServices" | "db">;
type WriteDeps = ReadDeps & {
  hub: Pick<LoggedWorkSessionDeps["hub"], "notifySystem">;
};

export async function buildAiServicesView(
  deps: ReadDeps,
): Promise<SystemAiServicesResponse> {
  const services = orderedAiServices(deps);
  const statuses = await Promise.all(
    services.map((service) => deps.aiServices.status(aiServiceKey(service))),
  );
  return {
    selections: getAiServiceSelections(deps.db),
    services: services.map((service, index) => ({
      id: service.id,
      displayName: service.displayName,
      pluginId: service.pluginId,
      tasks: aiServiceTasks(service),
      automaticRank: index,
      status: statuses[index] ?? { ready: false, message: "Unknown" },
    })),
  };
}

export async function updateAiServiceSelection(
  deps: WriteDeps,
  request: SetAiServiceSelectionRequest,
): Promise<SystemAiServicesResponse> {
  const { selection, task } = request;
  if (selection.mode === "service") {
    const service = deps.aiServices.get(selection);
    if (service === null) {
      throw new ApiError(
        400,
        "invalid_request",
        `No loaded plugin "${selection.pluginId}" serves AI service "${selection.serviceId}"`,
      );
    }
    if (!aiServiceSupportsTask(service, task)) {
      throw new ApiError(
        400,
        "invalid_request",
        `AI service "${service.id}" does not handle ${task}`,
      );
    }
  }
  setAiServiceSelection(deps.db, task, selection);
  deps.hub.notifySystem(["config-changed"]);
  return buildAiServicesView(deps);
}
