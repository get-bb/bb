import { z } from "zod";
import { headerNames, local, remote, servers, table } from "./parse.js";

const config = z.object({ mcpServers: servers });
const entry = z.object({
  httpUrl: z.string().optional(),
  url: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  cwd: z.string().optional(),
  headers: headerNames,
});
export function gemini(text: string) {
  return table("gemini", config.parse(JSON.parse(text)).mcpServers, (value) => {
    const e = entry.parse(value);
    if (e.httpUrl !== undefined) return remote(e.httpUrl, "http", e.headers);
    if (e.url !== undefined) return remote(e.url, "sse", e.headers);
    return local(e.command, e.args, e.env, e.cwd);
  });
}
