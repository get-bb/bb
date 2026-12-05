import { getNonDestroyedHost, listProjectSourcesByProjectIds } from "@bb/db";
import type { Project, PromptInput } from "@bb/domain";
import type { ThreadWhereHint } from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";

interface WhereHintCheckout {
  hostName: string;
  path: string;
}

export interface WhereHintFacts {
  /** The thread's project; `null` for a thread filed under no project. */
  project: { name: string; gitRemoteUrl: string | null } | null;
  /** The suggested machine; `null` when the hint names the project alone. */
  machine: { name: string } | null;
  /** The project's checkout on the suggested machine, when it has one. */
  checkoutPath: string | null;
  /** The project's checkouts on other machines. */
  otherCheckouts: readonly WhereHintCheckout[];
}

const MAX_OTHER_CHECKOUTS = 3;

/** What the person sees under their message: "Hint: bb on bee". */
export function whereHintCaption(facts: WhereHintFacts): string {
  const names = [facts.project?.name, facts.machine?.name].filter(
    (name) => name !== undefined,
  );
  return `Hint: ${names.join(" on ")}`;
}

function listCheckouts(checkouts: readonly WhereHintCheckout[]): string {
  const listed = checkouts
    .slice(0, MAX_OTHER_CHECKOUTS)
    .map((checkout) => `${checkout.path} on "${checkout.hostName}"`);
  const more = checkouts.length - listed.length;
  return more > 0 ? `${listed.join(", ")} and ${more} more` : listed.join(", ");
}

/**
 * The one sentence the agent is told. It says where the person would start,
 * and that this is a suggestion that reserved nothing.
 */
export function whereHintNote(facts: WhereHintFacts): string {
  const { project, machine } = facts;
  const projectPart =
    project === null
      ? null
      : `project "${project.name}"${
          project.gitRemoteUrl === null
            ? ""
            : ` (git remote ${project.gitRemoteUrl})`
        }`;
  let place: string;
  if (projectPart === null) {
    place = `on the machine "${machine?.name ?? ""}"`;
  } else if (machine === null) {
    place =
      facts.otherCheckouts.length === 0
        ? `in ${projectPart}, which has no checkout on any machine yet`
        : `in ${projectPart}, checked out at ${listCheckouts(facts.otherCheckouts)}`;
  } else if (facts.checkoutPath !== null) {
    place = `in ${projectPart}, checkout ${facts.checkoutPath} on the machine "${machine.name}"`;
  } else {
    place = `in ${projectPart} on the machine "${machine.name}", where it has no checkout yet${
      facts.otherCheckouts.length === 0
        ? ""
        : ` (it is checked out at ${listCheckouts(facts.otherCheckouts)})`
    }`;
  }
  return `[The person suggests working ${place}. This is a hint, not an instruction: start there unless the message says otherwise. Nothing was started, cloned or reserved for it.]`;
}

/**
 * Reads what a where-hint names and turns it into the agent-only item that
 * rides with the thread's first message.
 */
export function buildWhereHintInput(
  deps: Pick<AppDeps, "db">,
  args: {
    project: Pick<Project, "id" | "kind" | "name" | "gitRemoteUrl">;
    whereHint: ThreadWhereHint;
  },
): PromptInput {
  const { project, whereHint } = args;
  const host =
    whereHint.hostId === null
      ? null
      : getNonDestroyedHost(deps.db, whereHint.hostId);
  if (whereHint.hostId !== null && host === null) {
    throw new ApiError(
      400,
      "invalid_request",
      "whereHint names no known machine",
    );
  }
  if (project.kind === "personal" && host === null) {
    throw new ApiError(
      400,
      "invalid_request",
      "whereHint needs a machine when the thread is filed under no project",
    );
  }
  const sources =
    project.kind === "personal"
      ? []
      : listProjectSourcesByProjectIds(deps.db, [project.id]);
  const otherCheckouts: WhereHintCheckout[] = [];
  let checkoutPath: string | null = null;
  for (const source of sources) {
    if (host !== null && source.hostId === host.id) {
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
    machine: host === null ? null : { name: host.name },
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
