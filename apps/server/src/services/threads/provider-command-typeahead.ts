import {
  providerCommandSectionRank,
  type CommandListResponse,
  type ProviderCommand,
} from "@bb/server-contract";
import type { ThreadProviderCommand } from "@bb/domain";
import type { HostProviderCommand } from "@bb/host-daemon-contract";
import type { ProviderRegistration } from "../providers/provider-registry.js";
import type { ResolvedSkillCatalogEntry } from "../skills/injected-skills.js";

const BUILT_IN_PROVIDER_COMMANDS: ProviderCommand[] = [
  {
    name: "clear",
    source: "command",
    origin: "builtin",
    description: "Start fresh context in this thread",
    argumentHint: null,
    submitOnSelect: true,
  },
  {
    name: "compact",
    source: "command",
    origin: "builtin",
    description: "Compact context",
    argumentHint: null,
    submitOnSelect: true,
  },
];

function providerComposerHasSkillsAction(
  composerActions: readonly { kind: string }[],
): boolean {
  return composerActions.some((action) => action.kind === "skills");
}

export function providerHasCommandSurface(
  registration: ProviderRegistration,
): boolean {
  return providerComposerHasSkillsAction(registration.info.composerActions);
}

function toProviderCommand(command: HostProviderCommand): ProviderCommand {
  return {
    name: command.name,
    source: command.source,
    origin: command.origin,
    description: command.description,
    argumentHint: command.argumentHint,
    submitOnSelect: false,
  };
}

function toSkillCommand(entry: ResolvedSkillCatalogEntry): ProviderCommand {
  const { provenance, runtimeSource } = entry;
  return {
    name: runtimeSource.name,
    source: "skill",
    origin: provenance.kind === "project" ? "project" : "user",
    description: runtimeSource.description,
    argumentHint: null,
    submitOnSelect: false,
    ...(provenance.kind === "plugin" ? { pluginId: provenance.pluginId } : {}),
  };
}

function dedupeBySourceAndName(commands: ProviderCommand[]): ProviderCommand[] {
  const byKey = new Map<string, ProviderCommand>();
  for (const command of commands) {
    const key = `${command.source} ${command.name}`;
    const existing = byKey.get(key);
    if (!existing || commandOriginRank(command) > commandOriginRank(existing)) {
      byKey.set(key, command);
    }
  }
  return [...byKey.values()];
}

function commandOriginRank(command: ProviderCommand): number {
  switch (command.origin) {
    case "builtin":
      return 2;
    case "project":
      return 1;
    case "user":
      return 0;
  }
}

function compareCommands(a: ProviderCommand, b: ProviderCommand): number {
  const bySection =
    providerCommandSectionRank(a) - providerCommandSectionRank(b);
  if (bySection !== 0) {
    return bySection;
  }
  return a.name.localeCompare(b.name);
}

function toLiveCommand(command: ThreadProviderCommand): ProviderCommand {
  return {
    name: command.name,
    source: "command",
    origin: "builtin",
    description: command.description === "" ? null : command.description,
    argumentHint: command.inputHint ?? null,
    submitOnSelect: false,
  };
}

interface BuildCommandListResponseArgs {
  commands: HostProviderCommand[];
  liveCommands: readonly ThreadProviderCommand[];
  includeBuiltinCompact: boolean;
  skillCatalog: readonly ResolvedSkillCatalogEntry[];
}

export function buildCommandListResponse(
  args: BuildCommandListResponseArgs,
): CommandListResponse {
  const scanned = dedupeBySourceAndName([
    ...BUILT_IN_PROVIDER_COMMANDS.filter(
      (command) => command.name !== "compact" || args.includeBuiltinCompact,
    ),
    ...args.skillCatalog.map(toSkillCommand),
    ...args.commands.map(toProviderCommand),
  ]);
  const scannedNames = new Set(scanned.map((command) => command.name));
  return {
    commands: [
      ...scanned,
      ...args.liveCommands
        .filter((command) => !scannedNames.has(command.name))
        .map(toLiveCommand),
    ].sort(compareCommands),
  };
}
