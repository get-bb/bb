import { execPortableFile } from "@bb/process-utils";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const OPENCODE_API_TIMEOUT_MS = 15_000;
const BB_MANAGED_ACTIONS = [
  "edit",
  "shell",
  "webfetch",
  "external_directory",
] as const;

const permissionRuleSchema = z
  .object({
    action: z.string(),
    resource: z.string(),
    effect: z.string(),
  })
  .passthrough();
type OpenCodePermissionRule = z.infer<typeof permissionRuleSchema>;

const sessionResponseSchema = z.object({
  data: z.object({
    permissions: z.array(permissionRuleSchema).optional(),
  }),
});

export function openCodeUsesSessionPermissions(
  agentVersion: string | undefined,
): boolean {
  const major = Number.parseInt(agentVersion?.split(".")[0] ?? "", 10);
  return Number.isInteger(major) && major >= 2;
}

export function bbOpenCodePermissionRules(
  permissionMode: "accept-edits" | "full",
  agent: string | undefined,
): OpenCodePermissionRule[] {
  const effect = permissionMode === "full" ? "allow" : "ask";
  return BB_MANAGED_ACTIONS.filter(
    (action) => action !== "edit" || agent !== "plan",
  ).map((action) => ({
    action,
    resource: "*",
    effect: action === "edit" ? "allow" : effect,
  }));
}

export function mergeOpenCodePermissionRules(
  current: readonly OpenCodePermissionRule[],
  permissionMode: "accept-edits" | "full",
  agent: string | undefined,
): OpenCodePermissionRule[] {
  const managed = bbOpenCodePermissionRules(permissionMode, agent);
  const isManaged = (rule: OpenCodePermissionRule): boolean =>
    rule.resource === "*" &&
    (BB_MANAGED_ACTIONS.some((action) => action === rule.action) ||
      (agent === "plan" && rule.action === "edit" && rule.effect === "allow"));
  return [...managed, ...current.filter((rule) => !isManaged(rule))];
}

let reportedUnmanagedLaunch = false;

export async function applyOpenCodeSessionPermissions(args: {
  agentCommand: string;
  agentArgs: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  sessionId: string;
  permissionMode: "accept-edits" | "full";
  agent: string | undefined;
}): Promise<void> {
  const sessionPath = `/api/session/${encodeURIComponent(args.sessionId)}`;
  if (args.agentArgs.at(-1) !== "acp") {
    const problem = `bb cannot apply its permission mode to OpenCode ${args.agentCommand} ${args.agentArgs.join(" ")}: the launch command must end with "acp".`;
    if (args.permissionMode !== "full") {
      throw new Error(problem);
    }
    if (!reportedUnmanagedLaunch) {
      reportedUnmanagedLaunch = true;
      process.stderr.write(
        `acp bridge: ${problem} Full Access has nothing to enforce, so the session continues without bb's rules.\n`,
      );
    }
    return;
  }
  const api = (apiArgs: string[]) =>
    execPortableFile(
      args.agentCommand,
      [...args.agentArgs.slice(0, -1), "api", ...apiArgs],
      {
        cwd: args.cwd,
        env: args.env,
        maxBuffer: 4 * 1024 * 1024,
        timeout: OPENCODE_API_TIMEOUT_MS,
      },
    );
  const session = sessionResponseSchema.parse(
    JSON.parse((await api(["GET", sessionPath])).stdout),
  );
  const current = session.data.permissions ?? [];
  const permissions = mergeOpenCodePermissionRules(
    current,
    args.permissionMode,
    args.agent,
  );
  if (isDeepStrictEqual(permissions, current)) {
    return;
  }
  await api(["PATCH", sessionPath, "-d", JSON.stringify({ permissions })]);
}
