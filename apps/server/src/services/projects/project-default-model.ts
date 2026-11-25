import type { AvailableModel, ProjectDefaultModel } from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { resolvePrimaryHostId } from "../hosts/primary-host.js";
import { resolveSystemProviderModels } from "../system/execution-options.js";

interface ProjectDefaultModelCatalogArgs {
  cwd?: string;
  defaultModel: ProjectDefaultModel;
  hostId: string;
}

type ProjectDefaultModelCatalogMatch =
  | { kind: "offered"; model: AvailableModel }
  | { kind: "missing"; offeredModels: readonly AvailableModel[] }
  | { kind: "unverified" };

async function matchProjectDefaultModelInCatalog(
  deps: LoggedWorkSessionDeps,
  args: ProjectDefaultModelCatalogArgs,
): Promise<ProjectDefaultModelCatalogMatch> {
  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    providerId: args.defaultModel.providerId,
  });
  if (catalog.modelLoadError !== null) {
    return { kind: "unverified" };
  }
  const model = [...catalog.models, ...catalog.selectedOnlyModels].find(
    (candidate) => candidate.model === args.defaultModel.model,
  );
  return model === undefined
    ? { kind: "missing", offeredModels: catalog.models }
    : { kind: "offered", model };
}

export async function isProjectDefaultModelOffered(
  deps: LoggedWorkSessionDeps,
  args: ProjectDefaultModelCatalogArgs,
): Promise<boolean> {
  const { providerRegistry } = deps;
  if (
    providerRegistry.disabledProviderIds().has(args.defaultModel.providerId) ||
    providerRegistry.get(args.defaultModel.providerId)?.info.available !== true
  ) {
    return false;
  }
  const match = await matchProjectDefaultModelInCatalog(deps, args);
  return match.kind !== "missing";
}

export async function validateProjectDefaultModel(
  deps: LoggedWorkSessionDeps,
  defaultModel: ProjectDefaultModel,
): Promise<void> {
  await deps.providerRegistry.whenRegistrationsSettled();
  const registration = deps.providerRegistry.get(defaultModel.providerId);
  if (registration === null) {
    const registeredProviderIds = deps.providerRegistry
      .list()
      .map((provider) => provider.info.id)
      .join(", ");
    throw new ApiError(
      400,
      "invalid_request",
      `Unknown provider "${defaultModel.providerId}". Registered provider ids: ${registeredProviderIds || "(none)"}.`,
    );
  }
  const hostId = resolvePrimaryHostId(deps);
  if (hostId === null) {
    return;
  }
  const match = await matchProjectDefaultModelInCatalog(deps, {
    defaultModel,
    hostId,
  });
  if (match.kind === "missing") {
    throw new ApiError(
      400,
      "invalid_request",
      `${registration.info.displayName} does not offer model "${defaultModel.model}". Offered models: ${match.offeredModels.map((model) => model.model).join(", ") || "(none)"}.`,
    );
  }
  if (
    match.kind === "offered" &&
    match.model.reasoningDiscovery === "known" &&
    match.model.supportedReasoningEfforts.length > 0 &&
    !match.model.supportedReasoningEfforts.some(
      (effort) => effort.reasoningEffort === defaultModel.reasoningLevel,
    )
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `${match.model.displayName || match.model.model} does not support the "${defaultModel.reasoningLevel}" reasoning level. Supported reasoning levels: ${match.model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort).join(", ")}.`,
    );
  }
}
