import * as AzureDevOps from "./sourceControl/azureDevOps.ts";
import * as Bitbucket from "./sourceControl/bitbucket.ts";
import { makeSourceControlClientRegistry } from "./sourceControl/core.ts";

export {
  UNKNOWN_SOURCE_CONTROL_CLIENT,
  type ChangeRequestTerminology,
  type SourceControlClientDefinition,
} from "./sourceControl/core.ts";
import * as Forgejo from "./sourceControl/forgejo.ts";
import * as GitCafe from "./sourceControl/gitcafe.ts";
import * as GitHub from "./sourceControl/github.ts";
import * as GitLab from "./sourceControl/gitlab.ts";

/**
 * GitHub comes first because a repository that has not reported its host yet reads as GitHub,
 * which is what clients have always shown there. A change request URL goes to the first host
 * whose shape it has, so GitCafe, which claims `/pulls/` only on its own hostnames, comes before
 * Forgejo, which claims it everywhere.
 */
const BUILT_IN_SOURCE_CONTROL_CLIENTS = [
  GitHub.definition,
  GitLab.definition,
  GitCafe.definition,
  Forgejo.definition,
  Bitbucket.definition,
  AzureDevOps.definition,
];

export const sourceControlClients = makeSourceControlClientRegistry(
  BUILT_IN_SOURCE_CONTROL_CLIENTS,
);

export type {} from "./sourceControl/github.ts";
