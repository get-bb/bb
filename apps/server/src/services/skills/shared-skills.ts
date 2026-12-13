import {
  folderSkillRootSchema,
  type FolderContextSource,
  normalizeProviderNativeRoots,
  providerNativeRootsAreEmpty,
  type ProviderNativeRoots,
} from "@bb/domain";
import type {
  AdditionalSkillRoot,
  DiscoveredSkill,
} from "@bb/host-daemon-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { hostPathDirname } from "../lib/host-path.js";
import { listNativeRootSkills } from "../providers/native-roots.js";
import {
  skillFrontmatterSchema,
  type SharedInjectedSkillSource,
} from "./injected-skills.js";
import type { SkillRegistration } from "./skill-listing.js";

export interface ResolvedSharedSkills {
  runtimeSources: SharedInjectedSkillSource[];
  summaries: SkillRegistration[];
  identities: ReadonlyMap<string, { contentSha256: string; realPath: string }>;
}

function toSharedSkill(
  deps: Pick<LoggedWorkSessionDeps, "logger">,
  skill: DiscoveredSkill,
): {
  runtimeSource: SharedInjectedSkillSource;
  summary: SkillRegistration;
} | null {
  const sourceType = skill.rootKind;
  if (sourceType !== "shared-user" && sourceType !== "shared-project") {
    return null;
  }
  const metadata = skillFrontmatterSchema.safeParse({
    name: skill.name,
    description: skill.description,
  });
  if (!metadata.success) {
    deps.logger.warn(
      {
        filePath: skill.filePath,
        name: skill.name,
        reason: metadata.error.message,
      },
      "Skipping invalid shared skill",
    );
    return null;
  }
  return {
    runtimeSource: {
      kind: "host-path",
      sourceType,
      name: skill.name,
      description: metadata.data.description,
      sourceRootPath: hostPathDirname(skill.filePath),
      skillFilePath: skill.filePath,
    },
    summary: {
      id: skill.id,
      name: skill.name,
      description: metadata.data.description,
      provider: null,
      scope: sourceType,
      pluginId: null,
      filePath: skill.filePath,
      manageable: false,
      registrySkillId: null,
    },
  };
}

export function additionalSkillRoots(
  sources: readonly FolderContextSource[],
  folderPaths: readonly string[],
): AdditionalSkillRoot[] {
  const roots = folderSkillRootSchema.options.filter((root) =>
    sources.includes(root),
  );
  return folderPaths.flatMap((folderPath) =>
    roots.map((relativePath) => ({ folderPath, relativePath })),
  );
}

export function sharedSkillNativeRoots(
  deps: Pick<LoggedWorkSessionDeps, "config">,
): ProviderNativeRoots {
  return normalizeProviderNativeRoots(deps.config.sharedSkillRoots);
}

export async function resolveSharedSkills(
  deps: LoggedWorkSessionDeps,
  args: { hostId: string; cwd: string | null },
): Promise<ResolvedSharedSkills> {
  const roots = sharedSkillNativeRoots(deps);
  if (providerNativeRootsAreEmpty(roots)) {
    return { runtimeSources: [], summaries: [], identities: new Map() };
  }
  const result = await listNativeRootSkills(deps, {
    registrations: [],
    sharedRoots: roots,
    additionalSkillRoots: [],
    hostId: args.hostId,
    cwd: args.cwd,
  });
  return toResolvedSharedSkills(deps, result.sharedSkills);
}

export function toResolvedSharedSkills(
  deps: Pick<LoggedWorkSessionDeps, "logger">,
  skills: readonly DiscoveredSkill[],
): ResolvedSharedSkills {
  const resolved: Array<NonNullable<ReturnType<typeof toSharedSkill>>> = [];
  const summaries: SkillRegistration[] = [];
  const scopedNames = new Set<string>();
  for (const skill of skills) {
    const entry = toSharedSkill(deps, skill);
    if (entry === null) continue;
    summaries.push(entry.summary);
    const key = `${entry.runtimeSource.sourceType}\0${entry.runtimeSource.name}`;
    if (scopedNames.has(key)) {
      deps.logger.debug(
        {
          filePath: entry.summary.filePath,
          name: entry.runtimeSource.name,
        },
        "Lower-priority shared skill overridden by an earlier root",
      );
      continue;
    }
    scopedNames.add(key);
    resolved.push(entry);
  }
  return {
    identities: new Map(
      skills.map((skill) => [
        skill.id,
        { contentSha256: skill.contentSha256, realPath: skill.realPath },
      ]),
    ),
    runtimeSources: resolved.map((entry) => entry.runtimeSource),
    summaries,
  };
}
