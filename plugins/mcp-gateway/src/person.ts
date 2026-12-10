import type {
  ExperimentalPluginActor,
  PluginInteractionResult,
} from "@get-bb/plugin-sdk";

export function isPerson(actor: ExperimentalPluginActor | undefined): boolean {
  return actor?.kind === "person";
}

export function describeActor(
  actor: ExperimentalPluginActor | undefined,
): string {
  if (actor === undefined) return "someone bb could not name";
  switch (actor.kind) {
    case "person":
      return "the person";
    case "agent":
      return actor.verified
        ? `the agent of thread ${actor.threadId}`
        : `a command in thread ${actor.threadId}'s environment`;
    case "plugin":
      return `the plugin ${actor.pluginId}`;
    case "bb":
      return "bb itself";
  }
}

export function answeredByAgent(
  result: PluginInteractionResult,
  what: string,
): string | null {
  if (result.outcome !== "submitted") return null;
  const actor = result.experimental_answeredBy;
  if (isPerson(actor)) return null;
  return `The card to ${what} was answered by ${describeActor(actor)}, not the person. Only the person can answer it, in bb. Nothing changed.`;
}

export function needsPersonMessage(
  actor: ExperimentalPluginActor | undefined,
  what: string,
): string {
  return `Only the person can ${what} directly; this call came from ${describeActor(actor)}. An agent asks with the bb_mcp_* tools or \`bb mcp-gateway\` from its thread, which show the person a card.`;
}
