import type { Tool } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { Extensions } from "./extensions.js";

export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";
export const APP_EXTENSIONS: Extensions = {
  [UI_EXTENSION]: { mimeTypes: [APP_MIME_TYPE] },
};

const APP_SCHEME = "ui://";
const LEGACY_URI_KEY = "ui/resourceUri";
const DEFAULT_VISIBILITY: readonly string[] = ["model", "app"];

const toolUiSchema = z.looseObject({
  resourceUri: z.string().optional(),
  visibility: z.array(z.string()).optional(),
});

const toolMetaSchema = z.looseObject({
  ui: toolUiSchema.optional(),
  [LEGACY_URI_KEY]: z.string().optional(),
});

type ToolMeta = z.infer<typeof toolMetaSchema>;

function toolMeta(tool: Pick<Tool, "_meta">): ToolMeta | null {
  const parsed = toolMetaSchema.safeParse(tool._meta);
  return parsed.success ? parsed.data : null;
}

export function visibilityOf(tool: Pick<Tool, "_meta">): readonly string[] {
  return toolMeta(tool)?.ui?.visibility ?? DEFAULT_VISIBILITY;
}

export function visibleToModel(tool: Pick<Tool, "_meta">): boolean {
  return visibilityOf(tool).includes("model");
}

export function callableByApp(tool: Pick<Tool, "_meta">): boolean {
  return visibilityOf(tool).includes("app");
}

export function isAppUri(uri: string): boolean {
  return uri.slice(0, APP_SCHEME.length).toLowerCase() === APP_SCHEME;
}

export function appResourceUri(tool: Pick<Tool, "_meta">): string | null {
  const meta = toolMeta(tool);
  const uri = meta?.ui?.resourceUri ?? meta?.[LEGACY_URI_KEY];
  return uri !== undefined && isAppUri(uri) ? uri : null;
}

export function withExposedAppUri(
  tool: Tool,
  rename: (uri: string) => string,
): Tool {
  const meta = toolMeta(tool);
  if (meta === null || appResourceUri(tool) === null) return tool;
  const next: ToolMeta = { ...meta };
  if (meta.ui?.resourceUri !== undefined && isAppUri(meta.ui.resourceUri)) {
    next.ui = { ...meta.ui, resourceUri: rename(meta.ui.resourceUri) };
  }
  const legacy = meta[LEGACY_URI_KEY];
  if (legacy !== undefined && isAppUri(legacy)) {
    next[LEGACY_URI_KEY] = rename(legacy);
  }
  return { ...tool, _meta: next };
}
