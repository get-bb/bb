import { defineService, local } from "./contract.js";
export interface CommandInfo {
  installedPath: string | null;
  onPath: boolean;
  shadowedBy: { path: string; source: "machine" | "npm" | "other" } | null;
  supported: boolean;
}
type Target = { hostId: string; hostName: string };
export type MachineSkill = Target & {
  status: "installed" | "outdated" | "missing" | "unknown";
};
export type SkillResult = Target &
  (
    | { ok: true; installations: { name: string; path: string }[] }
    | { ok: false; errorMessage: string }
  );
export const CliChecks = defineService("system/cli-checks", {
  command: local<(signal?: AbortSignal) => Promise<CommandInfo>>(),
  skills:
    local<
      (
        hostIds?: readonly string[],
        signal?: AbortSignal,
      ) => Promise<{ machines: MachineSkill[] }>
    >(),
});
export const CliCommand = defineService("system/cli-command", {
  install: local<() => Promise<CommandInfo>>(),
  remove: local<() => Promise<CommandInfo>>(),
});
export const CliSkills = defineService("system/cli-skills", {
  install:
    local<
      (hostIds: readonly string[]) => Promise<{ results: SkillResult[] }>
    >(),
});
