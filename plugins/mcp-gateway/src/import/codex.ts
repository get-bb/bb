import { parse } from "smol-toml";
import { z } from "zod";
import { headerNames, local, remote, servers, table } from "./parse.js";

const config = z.object({ mcp_servers: servers });
const entry = z.object({
  url: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
  env_vars: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  bearer_token_env_var: z.string().optional(),
  http_headers: headerNames,
  env_http_headers: headerNames,
  http_headers_helper: z.unknown().optional(),
});
export function codex(text: string) {
  return table(
    "codex-config",
    config.parse(parse(text)).mcp_servers,
    (value) => {
      const e = entry.parse(value);
      if (e.command !== undefined)
        return local(
          e.command,
          e.args,
          {
            ...Object.fromEntries((e.env_vars ?? []).map((name) => [name, ""])),
            ...e.env,
          },
          e.cwd,
        );
      return remote(
        e.url,
        "http",
        [
          ...e.http_headers,
          ...e.env_http_headers,
          ...(e.bearer_token_env_var === undefined ? [] : ["Authorization"]),
        ],
        e.http_headers_helper !== undefined,
      );
    },
  );
}
