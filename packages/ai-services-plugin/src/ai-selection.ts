import type { ServiceClient } from "@get-bb/plugin";
import type { AiServices } from "@get-bb/plugin/ai-services";
import {
  aiServiceKey,
  aiServiceSupportsTask,
  aiServiceTasks,
  type AiHost,
} from "./host.js";
import { orderedAiServices } from "./ai-tasks.js";

type Client = ServiceClient<typeof AiServices>;
type View = ReturnType<Client["list"]>;

export async function readAiCatalog(deps: AiHost): View {
  const rows = await Promise.all(
    orderedAiServices(deps).map(async (service) => ({
      service,
      status: await deps.models.status(aiServiceKey(service)),
    })),
  );
  return {
    selections: deps.selections(),
    services: rows
      .filter(({ service }) => deps.models.lifetime(service))
      .map(({ service, status }, automaticRank) => ({
        id: service.id,
        displayName: service.displayName,
        pluginId: service.pluginId,
        tasks: aiServiceTasks(service),
        automaticRank,
        status,
      })),
  };
}

export async function selectCatalogModel(
  deps: AiHost,
  request: Parameters<Client["select"]>[0],
): View {
  const { selection, task } = request;
  if (selection.mode === "service") {
    const service = deps.models.get(selection);
    if (service === null) {
      throw deps.invalid(
        `No loaded plugin "${selection.pluginId}" serves AI service "${selection.serviceId}"`,
      );
    }
    if (!aiServiceSupportsTask(service, task)) {
      throw deps.invalid(`AI service "${service.id}" does not handle ${task}`);
    }
  }
  deps.save(task, selection);
  return readAiCatalog(deps);
}
