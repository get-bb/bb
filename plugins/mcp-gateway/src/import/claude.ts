import { z } from "zod";
import { headerNames, local, remote, servers, table } from "./parse.js";
import type { ParsedFile } from "./parse.js";

const config = z.object({ mcpServers: servers });
const user = config.extend({
  projects: z.record(z.string(), z.unknown()).optional(),
});
const entry = z.object({
  type: z.enum(["http", "sse", "stdio"]).optional(),
  url: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  headers: headerNames,
  headersHelper: z.string().optional(),
});

function parse(value: unknown) {
  const e = entry.parse(value);
  return e.type === "stdio" || (!e.type && e.command !== undefined)
    ? local(e.command, e.args, e.env)
    : remote(
        e.url,
        e.type === "sse" ? "sse" : "http",
        e.headers,
        e.headersHelper !== undefined,
      );
}

export function claudeUser(
  text: string,
  projectPath: string | null,
): ParsedFile {
  const root = user.parse(JSON.parse(text));
  const result = table("claude-user", root.mcpServers, parse);
  if (
    projectPath !== null &&
    root.projects &&
    Object.hasOwn(root.projects, projectPath)
  ) {
    const project = config.safeParse(root.projects[projectPath]);
    if (!project.success) return { ...result, malformed: true };
    const scoped = table("claude-project", project.data.mcpServers, parse);
    result.entries.push(...scoped.entries);
    result.malformed ||= scoped.malformed;
  }
  return result;
}

export function claudeProject(text: string): ParsedFile {
  return table("mcp-json", config.parse(JSON.parse(text)).mcpServers, parse);
}
