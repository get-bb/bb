import type { ProjectDefaultEnvironment } from "@bb/domain";
import { ApiError } from "../../errors.js";
import { getEnvironmentProvider } from "../plugins/plugin-environment-provider-registry.js";
import { parseProviderInputs } from "../threads/thread-environment-placement.js";

export async function validateProjectDefaultEnvironment(
  defaultEnvironment: ProjectDefaultEnvironment,
): Promise<void> {
  const { environmentProviderId } = defaultEnvironment;
  const record = getEnvironmentProvider(environmentProviderId);
  if (record === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      `Unknown environment provider "${environmentProviderId}". \`bb environment providers\` lists the providers a project can default to.`,
    );
  }
  if (record.provider.requires.projectless) {
    throw new ApiError(
      400,
      "invalid_request",
      `The "${environmentProviderId}" environment provider serves only threads that have no project.`,
    );
  }
  await parseProviderInputs(record, defaultEnvironment.inputs);
}
