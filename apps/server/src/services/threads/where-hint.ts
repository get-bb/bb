import {
  getEnvironment,
  getNonDestroyedHost,
  listProjectSourcesByProjectIds,
} from "@bb/db";
import type { JsonValue, Project, PromptInput } from "@bb/domain";
import type { CreateThreadEnvironmentArgs } from "@bb/server-contract";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
} from "../plugins/plugin-environment-provider-registry.js";
import { getMachineProvider } from "../plugins/plugin-machine-provider-registry.js";

/**
 * What a thread of a server-placed provider is asked to work in. Such a thread
 * has no environment, so the request's `environment` is not made or reused:
 * it is described to the agent, once.
 */
export type HintedEnvironment = Exclude<
  CreateThreadEnvironmentArgs,
  { type: "project-default" }
>;

interface WhereHintCheckout {
  hostName: string;
  path: string;
}

type WhereHintBranch =
  | { kind: "existing"; name: string }
  | { kind: "new"; baseBranch: string };

export type WhereHintMachine =
  | { kind: "existing"; name: string }
  | {
      kind: "new";
      providerId: string;
      providerName: string;
      inputs: JsonValue | null;
    };

export type WhereHintPlace =
  /** The project's checkout, or another path, on the machine. */
  | { kind: "checkout"; path: string | null; branch: WhereHintBranch | null }
  /** A git worktree that does not exist yet; `null` is the default branch. */
  | { kind: "new-worktree"; baseBranch: string | null }
  | { kind: "existing-worktree"; path: string }
  /** The machine and nothing more: a thread filed under no project. */
  | { kind: "machine" }
  /** An environment bb already has. */
  | {
      kind: "environment";
      id: string;
      name: string | null;
      path: string | null;
      branch: string | null;
    }
  /** What another environment provider would make. */
  | {
      kind: "provider";
      id: string;
      displayName: string;
      inputs: JsonValue | null;
    };

export interface WhereHintFacts {
  /** The thread's project; `null` for a thread filed under no project. */
  project: { name: string; gitRemoteUrl: string | null } | null;
  /** `null` when the provider picks the machine itself. */
  machine: WhereHintMachine | null;
  place: WhereHintPlace;
  /** The project's checkout on the suggested machine, when it has one. */
  checkoutPath: string | null;
  /** The project's checkouts on other machines. */
  otherCheckouts: readonly WhereHintCheckout[];
}

const MAX_OTHER_CHECKOUTS = 3;

function lastPathSegment(path: string): string {
  return (
    path
      .split(/[\\/]/u)
      .filter((part) => part.length > 0)
      .at(-1) ?? path
  );
}

function captionPlace(place: WhereHintPlace): string | null {
  switch (place.kind) {
    case "checkout":
    case "machine":
      return null;
    case "new-worktree":
      return place.baseBranch === null
        ? "new worktree"
        : `new worktree off ${place.baseBranch}`;
    case "existing-worktree":
      return `worktree ${lastPathSegment(place.path)}`;
    case "environment":
      return (
        place.name ??
        place.branch ??
        (place.path === null ? place.id : lastPathSegment(place.path))
      );
    case "provider":
      return `new ${place.displayName}`;
  }
}

/** What the person sees under their message: "Hint: bb on bee". */
export function whereHintCaption(facts: WhereHintFacts): string {
  const what = [facts.project?.name, captionPlace(facts.place)]
    .filter((part) => part !== undefined && part !== null)
    .join(" · ");
  const where =
    facts.machine === null
      ? null
      : facts.machine.kind === "existing"
        ? facts.machine.name
        : `a new ${facts.machine.providerName} machine`;
  if (where === null) return `Hint: ${what}`;
  return what.length === 0 ? `Hint: ${where}` : `Hint: ${what} on ${where}`;
}

function listCheckouts(checkouts: readonly WhereHintCheckout[]): string {
  const listed = checkouts
    .slice(0, MAX_OTHER_CHECKOUTS)
    .map((checkout) => `${checkout.path} on "${checkout.hostName}"`);
  const more = checkouts.length - listed.length;
  return more > 0 ? `${listed.join(", ")} and ${more} more` : listed.join(", ");
}

function inputsNote(inputs: JsonValue | null): string {
  return inputs === null ? "" : `, inputs ${JSON.stringify(inputs)}`;
}

function machineNote(machine: WhereHintMachine | null): string {
  if (machine === null) return "on a machine that provider picks";
  return machine.kind === "existing"
    ? `on the machine "${machine.name}"`
    : `on a new machine from the machine provider "${machine.providerName}" (id ${machine.providerId}${inputsNote(machine.inputs)})`;
}

function placeNote(facts: WhereHintFacts): string {
  const { place, project } = facts;
  const projectNote =
    project === null
      ? null
      : `project "${project.name}"${
          project.gitRemoteUrl === null
            ? ""
            : ` (git remote ${project.gitRemoteUrl})`
        }`;
  const inProject = projectNote === null ? "" : `in ${projectNote}, `;
  const onMachine = machineNote(facts.machine);
  const checkoutThere =
    facts.checkoutPath === null
      ? ""
      : ` (the project's checkout there is ${facts.checkoutPath})`;
  switch (place.kind) {
    case "machine":
      return projectNote === null
        ? onMachine
        : `in ${projectNote} ${onMachine}`;
    case "checkout": {
      const path = place.path ?? facts.checkoutPath;
      const branch =
        place.branch === null
          ? ""
          : place.branch.kind === "existing"
            ? `, on the branch "${place.branch.name}"`
            : `, on a new branch off "${place.branch.baseBranch}"`;
      if (path === null && projectNote === null) return onMachine;
      if (path !== null) {
        return `${inProject}${projectNote === null ? "at" : "checkout"} ${path} ${onMachine}${branch}`;
      }
      return `in ${projectNote ?? "no project"} ${onMachine}, where it has no checkout yet${
        facts.otherCheckouts.length === 0
          ? ""
          : ` (it is checked out at ${listCheckouts(facts.otherCheckouts)})`
      }${branch}`;
    }
    case "new-worktree":
      return `${inProject}in a new git worktree off ${
        place.baseBranch === null
          ? "the default branch"
          : `the branch "${place.baseBranch}"`
      }, ${onMachine}${checkoutThere}`;
    case "existing-worktree":
      return `${inProject}in the git worktree ${place.path} ${onMachine}`;
    case "environment":
      return `${inProject}in the environment bb already has for it${
        place.name === null ? "" : ` named "${place.name}"`
      } (id ${place.id}): ${place.path ?? "no path yet"} ${onMachine}${
        place.branch === null ? "" : `, on the branch "${place.branch}"`
      }`;
    case "provider":
      return `${inProject}in a new "${place.displayName}" environment (environment provider ${place.id}${inputsNote(place.inputs)}), ${onMachine}${checkoutThere}`;
  }
}

/**
 * The one sentence the agent is told. It says where the person would start,
 * and that this is a suggestion for which nothing was made.
 */
export function whereHintNote(facts: WhereHintFacts): string {
  return `[The person suggests working ${placeNote(facts)}. This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned, created or reserved for it.]`;
}

function refuse(detail: string): never {
  throw new ApiError(400, "invalid_request", detail);
}

const checkoutInputsSchema = z
  .object({
    path: z.string().min(1).optional(),
    branch: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("existing"), name: z.string().min(1) }),
        z.object({ kind: z.literal("new"), baseBranch: z.string().min(1) }),
      ])
      .optional(),
  })
  .strict();

const worktreeInputsSchema = z.union([
  z.object({ kind: z.literal("existing"), path: z.string().min(1) }).strict(),
  z
    .object({
      branch: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("named"), name: z.string().min(1) }),
          z.object({ kind: z.literal("default") }),
        ])
        .optional(),
      folders: z.array(z.string()).max(0).optional(),
    })
    .strict(),
]);

/**
 * How the three environment providers bb ships read as a place. Inputs this
 * does not know, such as a worktree with more folders, are left to the
 * general wording, which carries them whole.
 */
function builtInProviderPlace(
  environmentProviderId: string,
  inputs: JsonValue | null,
): WhereHintPlace | null {
  if (
    environmentProviderId === DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace
  ) {
    return { kind: "machine" };
  }
  if (
    environmentProviderId === DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout
  ) {
    const parsed = checkoutInputsSchema.safeParse(inputs ?? {});
    return parsed.success
      ? {
          kind: "checkout",
          path: parsed.data.path ?? null,
          branch: parsed.data.branch ?? null,
        }
      : null;
  }
  if (environmentProviderId === DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree) {
    const parsed = worktreeInputsSchema.safeParse(inputs ?? {});
    if (!parsed.success) return null;
    if ("kind" in parsed.data) {
      return { kind: "existing-worktree", path: parsed.data.path };
    }
    const branch = parsed.data.branch;
    return {
      kind: "new-worktree",
      baseBranch: branch?.kind === "named" ? branch.name : null,
    };
  }
  return null;
}

function providerDisplayName(environmentProviderId: string): string {
  const displayName =
    getEnvironmentProvider(environmentProviderId)?.provider.displayName ??
    listEnvironmentCompositions().find(
      (record) => record.composition.id === environmentProviderId,
    )?.composition.displayName;
  return (
    displayName ??
    refuse(
      `environment names no known environment provider: "${environmentProviderId}"`,
    )
  );
}

interface HintedPlace {
  hostId: string | null;
  machine: WhereHintMachine | null;
  place: WhereHintPlace;
}

function readHintedPlace(
  deps: Pick<AppDeps, "db">,
  args: { environment: HintedEnvironment; projectId: string },
): HintedPlace {
  const { environment } = args;
  const existingMachine = (hostId: string) => {
    const host = getNonDestroyedHost(deps.db, hostId);
    if (host === null) refuse("environment names no known machine");
    return {
      hostId: host.id,
      machine: { kind: "existing", name: host.name },
    } as const;
  };
  if (environment.type === "reuse") {
    const row = getEnvironment(deps.db, environment.environmentId);
    if (row === null || row.status === "destroyed") {
      refuse("environment names no environment bb has");
    }
    if (row.projectId !== args.projectId) {
      refuse("environment names an environment of another project");
    }
    return {
      ...existingMachine(row.hostId),
      place: {
        kind: "environment",
        id: row.id,
        name: row.name,
        path: row.path,
        branch: row.branchName,
      },
    };
  }
  if (environment.type === "host") {
    if (environment.hostId === undefined) {
      refuse(
        "environment names no machine, and a thread of a provider that runs in the bb server has nothing else to be told",
      );
    }
    const { workspace } = environment;
    return {
      ...existingMachine(environment.hostId),
      place:
        workspace.type === "personal"
          ? { kind: "machine" }
          : workspace.type === "managed-worktree"
            ? {
                kind: "new-worktree",
                baseBranch:
                  workspace.baseBranch.kind === "named"
                    ? workspace.baseBranch.name
                    : null,
              }
            : {
                kind: "checkout",
                path: workspace.path,
                branch: workspace.branch ?? null,
              },
    };
  }
  const { environmentProviderId, machine: selected } = environment;
  let target: Pick<HintedPlace, "hostId" | "machine">;
  if (selected === undefined) {
    target = { hostId: null, machine: null };
  } else if (selected.type === "existing") {
    target = existingMachine(selected.hostId);
  } else {
    const record = getMachineProvider(selected.machineProviderId);
    if (record === undefined) {
      refuse(
        `environment names no known machine provider: "${selected.machineProviderId}"`,
      );
    }
    target = {
      hostId: null,
      machine: {
        kind: "new",
        providerId: record.provider.id,
        providerName: record.provider.displayName,
        inputs: selected.inputs,
      },
    };
  }
  return {
    ...target,
    place: builtInProviderPlace(environmentProviderId, environment.inputs) ?? {
      kind: "provider",
      id: environmentProviderId,
      displayName: providerDisplayName(environmentProviderId),
      inputs: environment.inputs,
    },
  };
}

/**
 * Reads what the request's environment names and turns it into the agent-only
 * item that rides with the thread's first message. Nothing is made, reused or
 * reserved: the thread stays without an environment.
 */
export function buildWhereHintInput(
  deps: Pick<AppDeps, "db">,
  args: {
    environment: HintedEnvironment;
    project: Pick<Project, "id" | "kind" | "name" | "gitRemoteUrl">;
  },
): PromptInput {
  const { project } = args;
  const hinted = readHintedPlace(deps, {
    environment: args.environment,
    projectId: project.id,
  });
  const sources =
    project.kind === "personal"
      ? []
      : listProjectSourcesByProjectIds(deps.db, [project.id]);
  const otherCheckouts: WhereHintCheckout[] = [];
  let checkoutPath: string | null = null;
  for (const source of sources) {
    if (hinted.hostId !== null && source.hostId === hinted.hostId) {
      checkoutPath = source.path;
      continue;
    }
    const sourceHost = getNonDestroyedHost(deps.db, source.hostId);
    if (sourceHost === null) continue;
    otherCheckouts.push({ hostName: sourceHost.name, path: source.path });
  }
  const facts: WhereHintFacts = {
    project:
      project.kind === "personal"
        ? null
        : { name: project.name, gitRemoteUrl: project.gitRemoteUrl },
    machine: hinted.machine,
    place: hinted.place,
    checkoutPath,
    otherCheckouts,
  };
  return {
    type: "text",
    text: `\n\n${whereHintNote(facts)}`,
    mentions: [],
    caption: whereHintCaption(facts),
    visibility: "agent-only",
  };
}
