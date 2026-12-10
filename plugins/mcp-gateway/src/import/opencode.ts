import stripJsonComments from "strip-json-comments";
import { z } from "zod";
import { headerNames, local, remote, servers, table } from "./parse.js";

const config = z.object({ mcp: servers });
const entry = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("remote"),
    url: z.string(),
    headers: headerNames,
  }),
  z.object({
    type: z.literal("local"),
    command: z.array(z.string()).min(1),
    environment: z.record(z.string(), z.unknown()).optional(),
  }),
]);
const toggle = z.strictObject({ enabled: z.boolean() });
export function opencode(text: string) {
  const { mcp } = config.parse(
    JSON.parse(stripJsonComments(text, { trailingCommas: true })),
  );
  const nested = mcp?.servers;
  const definitions =
    nested !== undefined &&
    !entry.safeParse(nested).success &&
    !toggle.safeParse(nested).success
      ? servers.parse(nested)
      : mcp;
  return table("opencode", definitions, (value) => {
    if (toggle.safeParse(value).success) return null;
    const e = entry.parse(value);
    return e.type === "local"
      ? local(e.command[0], e.command.slice(1), e.environment)
      : remote(e.url, "http", e.headers);
  });
}
