import type { DynamicTool } from "@bb/domain";
import { rankByWords } from "@bb/text-utils";
import { z } from "zod";

export const BRIDGE_SEARCH_TOOL_NAME = "bb_search_tools";
export const BRIDGE_CALL_TOOL_NAME = "bb_call_tool";

const DIRECT_LISTING_BUDGET_BYTES = 16_000;
const SEARCH_RESULT_MAX_BYTES = 8_000;
const SEARCH_LIMIT_DEFAULT = 8;
const SEARCH_LIMIT_MAX = 20;
const CUT_DESCRIPTION_CHARS = 400;

const BRIDGE_SEARCH_TOOL: DynamicTool = {
  name: BRIDGE_SEARCH_TOOL_NAME,
  description:
    "Find bb tools that are not in your tool list. Returns each matching tool's name, description and input schema. " +
    `Leave query out to list them in order. Run a tool you found with ${BRIDGE_CALL_TOOL_NAME}.`,
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Words to look for in tool names and descriptions, or a tool's exact name.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: SEARCH_LIMIT_MAX,
        description: `How many tools to return. Default ${SEARCH_LIMIT_DEFAULT}.`,
      },
    },
  },
  presentation: {
    label: { pending: "Searching bb tools", completed: "Searched bb tools" },
    icon: { glyph: "Search" },
  },
};

const BRIDGE_CALL_TOOL: DynamicTool = {
  name: BRIDGE_CALL_TOOL_NAME,
  description: `Run a bb tool by its exact name, as ${BRIDGE_SEARCH_TOOL_NAME} returns it, with arguments that match its input schema.`,
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "The bb tool's exact name." },
      arguments: {
        type: "object",
        description: "The tool's arguments, matching its input schema.",
      },
    },
    required: ["name"],
  },
};

export interface BridgeToolListing {
  listed: DynamicTool[];
  deferred: DynamicTool[];
}

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function listedShape(tool: DynamicTool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

export function planBridgeToolListing(
  tools: readonly DynamicTool[],
  defer: boolean,
): BridgeToolListing {
  if (!defer) return { listed: [...tools], deferred: [] };
  const listed: DynamicTool[] = [];
  const deferred: DynamicTool[] = [];
  let used = 0;
  for (const tool of tools) {
    const size = utf8Bytes(listedShape(tool));
    if (
      tool.alwaysListed === true &&
      used + size <= DIRECT_LISTING_BUDGET_BYTES
    ) {
      listed.push(tool);
      used += size;
    } else {
      deferred.push(tool);
    }
  }
  if (deferred.length === 0) return { listed, deferred };
  return {
    listed: [...listed, BRIDGE_SEARCH_TOOL, BRIDGE_CALL_TOOL],
    deferred,
  };
}

export function bridgeProxyTools(listing: BridgeToolListing): DynamicTool[] {
  return listing.deferred.length === 0
    ? []
    : [BRIDGE_SEARCH_TOOL, BRIDGE_CALL_TOOL];
}

export function deferredToolInstructions(
  listing: BridgeToolListing,
): string | undefined {
  if (listing.deferred.length === 0) return undefined;
  return [
    `Most bb tools are not in your tool list, so the list stays within this agent's tool budget. Find one with \`${BRIDGE_SEARCH_TOOL_NAME}\` (it returns each tool's name, description and input schema), then run it with \`${BRIDGE_CALL_TOOL_NAME}\`, passing its exact \`name\` and an \`arguments\` object that matches its schema. When an instruction tells you to call a bb tool you do not have, call it this way.`,
    `bb tools available through ${BRIDGE_CALL_TOOL_NAME}: ${listing.deferred.map((tool) => tool.name).join(", ")}`,
  ].join("\n\n");
}

const searchInputSchema = z.object({
  query: z.string().optional(),
  limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
});

function withoutDescriptions(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutDescriptions);
  if (schema === null || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) => key !== "description" || typeof value !== "string",
      )
      .map(([key, value]) => [key, withoutDescriptions(value)]),
  );
}

export function searchDeferredTools(
  listing: BridgeToolListing,
  input: unknown,
): { text: string; isError: boolean } {
  const parsed = searchInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      text: `Invalid ${BRIDGE_SEARCH_TOOL_NAME} arguments: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
      isError: true,
    };
  }
  const query = parsed.data.query?.trim() ?? "";
  const exact = listing.deferred.find((tool) => tool.name === query);
  const ranked = rankByWords(listing.deferred, query, (tool) => ({
    name: tool.name,
    text: tool.description,
  }));
  const found =
    exact === undefined
      ? ranked
      : [exact, ...ranked.filter((tool) => tool !== exact)];
  const shown: object[] = [];
  const fits = (entry: object) =>
    utf8Bytes({ tools: [...shown, entry], matched: found.length }) <=
    SEARCH_RESULT_MAX_BYTES;
  for (const tool of found.slice(
    0,
    parsed.data.limit ?? SEARCH_LIMIT_DEFAULT,
  )) {
    const candidates = [
      listedShape(tool),
      {
        name: tool.name,
        description: tool.description,
        inputSchema: withoutDescriptions(tool.inputSchema),
      },
      {
        name: tool.name,
        description: tool.description,
        note:
          shown.length === 0
            ? "Its input schema is too large to show here."
            : `Its input schema did not fit beside the tools above; search for "${tool.name}" alone.`,
      },
    ];
    const entry = candidates.find(fits);
    if (entry !== undefined) {
      shown.push(entry);
      continue;
    }
    if (shown.length === 0) {
      shown.push({
        name: tool.name,
        description: `${tool.description.slice(0, CUT_DESCRIPTION_CHARS)} (cut: this tool is too large to describe here)`,
      });
    }
    break;
  }
  return {
    text: JSON.stringify({ tools: shown, matched: found.length }),
    isError: false,
  };
}

const callInputSchema = z.object({
  name: z.string().min(1),
  arguments: z
    .union([z.record(z.string(), z.unknown()), z.string()])
    .optional(),
});

export type ProxiedToolCall =
  | { ok: true; name: string; arguments: Record<string, unknown> }
  | { ok: false; error: string };

export function readProxiedToolCall(input: unknown): ProxiedToolCall {
  const parsed = callInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: `${BRIDGE_CALL_TOOL_NAME} needs a tool "name" and an "arguments" object.`,
    };
  }
  const raw = parsed.data.arguments;
  if (typeof raw !== "string") {
    return { ok: true, name: parsed.data.name, arguments: raw ?? {} };
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    decoded = undefined;
  }
  const record = z.record(z.string(), z.unknown()).safeParse(decoded);
  return record.success
    ? { ok: true, name: parsed.data.name, arguments: record.data }
    : {
        ok: false,
        error: `${BRIDGE_CALL_TOOL_NAME} "arguments" must be a JSON object.`,
      };
}
