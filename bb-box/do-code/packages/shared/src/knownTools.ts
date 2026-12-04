/**
 * The tools the work log names and sums up itself, by the name their call carries: the agent's
 * `request_secret`, and `html_render`, which the timeline gives a `visual` call
 * (apps/web/src/threadTimeline.ts). Every other tool is drawn by the generic renderer.
 */
export type KnownToolLogo = "do-code";

export interface KnownToolPresentation {
  readonly displayName: string;
  readonly logo: KnownToolLogo;
}

export type KnownToolSummaryAction = "secret-request" | "html-render";

export interface KnownToolDefinition {
  readonly displayName: string;
  readonly labels: readonly [
    action: string,
    running: string,
    completed: string,
    detail: string,
  ];
  readonly icon: KnownToolLogo;
  readonly summaryAction: KnownToolSummaryAction;
}

function tool(
  labels: KnownToolDefinition["labels"],
  summaryAction: KnownToolSummaryAction,
): KnownToolDefinition {
  return {
    displayName: `${labels[0]} ${labels[3]}`,
    labels,
    icon: "do-code",
    summaryAction,
  };
}

const KNOWN_TOOLS: Readonly<Record<string, KnownToolDefinition>> = {
  request_secret: tool(
    ["Ask for", "Asking for", "Asked for", "a secret"],
    "secret-request",
  ),
  html_render: tool(
    ["Render", "Rendering", "Rendered", "an HTML page"],
    "html-render",
  ),
};

export const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.keys(KNOWN_TOOLS),
);

/** A call's name as a tool's, without the " completed" some titles end with. */
function knownToolName(value: string): string | null {
  const name = value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
  return Object.hasOwn(KNOWN_TOOLS, name) ? name : null;
}

export function resolveKnownToolId(
  toolName: string | null | undefined,
): string | null {
  return toolName == null ? null : knownToolName(toolName);
}

export function resolveKnownToolDefinition(
  toolName: string | null | undefined,
): KnownToolDefinition | null {
  const name = resolveKnownToolId(toolName);
  return name === null ? null : KNOWN_TOOLS[name]!;
}

export function resolveKnownToolPresentation(
  toolName: string | null | undefined,
): KnownToolPresentation | null {
  const definition = resolveKnownToolDefinition(toolName);
  return definition === null
    ? null
    : { displayName: definition.displayName, logo: "do-code" };
}
