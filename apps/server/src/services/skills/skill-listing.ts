import { createAsyncTtlMemo, type AsyncTtlMemo } from "@bb/async-cache";
import { firstPerIdentity, skillRegistrationId } from "@bb/skill-index";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveDataDirSkillsRootPath } from "@bb/config/skill-storage-paths";
import { getRelativeHostPathSegments } from "@bb/domain";
import { replaceFile } from "@bb/file-transfer";
import type { DiscoveredSkill, SkillRootKind } from "@bb/host-daemon-contract";
import type {
  SkillProvider,
  SkillScope,
  SkillSummary,
} from "@bb/server-contract";
import { editableSkillScopeSchema } from "@bb/server-contract";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import {
  remapDaemonFileRouteError,
  requireDaemonFileContentResult,
} from "../hosts/daemon-file-response.js";
import type { AppDeps } from "../../types.js";
import {
  hostPathBasename,
  hostPathDirname,
  joinHostPathSegments,
} from "../lib/host-path.js";
import {
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../hosts/online-rpc.js";
import type { ProjectSkillWorkspace as CommandWorkspace } from "../projects/project-workspace.js";
import { resolveServerOwnedSkillCatalogEntries } from "./injected-skills.js";
import { resolveSkillCatalog } from "./skill-catalog.js";
import { readRegistrySkillProvenance } from "./registry-skill-provenance.js";
import {
  sharedSkillNativeRoots,
  toResolvedSharedSkills,
} from "./shared-skills.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  SKILL_PATH_LIST_INCLUDE_HIDDEN,
} from "../../routes/path-list-policy.js";
import {
  listNativeRootSkills,
  providerHasNativeRootSurface,
} from "../providers/native-roots.js";
import { listSystemProviderInfosForHost } from "../system/execution-options.js";

export type SkillRegistration = Omit<SkillSummary, "providers"> & {
  provider: SkillProvider | null;
};
type IndexedSkillRegistration = SkillRegistration & {
  realPath: string;
  separateCopyDirs: readonly string[];
};
type ListedSkillWithLegacyProvider = SkillSummary & {
  provider: SkillProvider | null;
};

const SKILL_FILE_NAME = "SKILL.md";
const SERVER_SKILL_FILE_LIMIT = 200;
const SERVER_SKILL_CONTENT_LIMIT_BYTES = 25 * 1024 * 1024;

const SKILL_SCOPE_ORDER: readonly SkillScope[] = [
  "bb-project",
  "bb-user",
  "bb-builtin",
  "shared-project",
  "shared-user",
  "provider-project",
  "provider-user",
  "plugin",
];

function isBundledProviderSkill(filePath: string): boolean {
  return /(^|[\\/])\.system([\\/]|$)/u.test(filePath);
}

interface MappedScope {
  scope: SkillScope;
  provider: SkillProvider | null;
  manageable: boolean;
}

export function mapSkillScope(
  provider: SkillProvider,
  rootKind: SkillRootKind,
  filePath: string,
): MappedScope {
  switch (rootKind) {
    case "bb-project":
      return { scope: "bb-project", provider: null, manageable: true };
    case "bb-data-dir":
      return { scope: "bb-user", provider: null, manageable: true };
    case "bb-builtin":
      return { scope: "bb-builtin", provider: null, manageable: false };
    case "provider-project":
      return { scope: "provider-project", provider, manageable: true };
    case "provider-user":
      return {
        scope: "provider-user",
        provider,
        manageable: !isBundledProviderSkill(filePath),
      };
    case "shared-project":
      return { scope: "shared-project", provider: null, manageable: false };
    case "shared-user":
      return { scope: "shared-user", provider: null, manageable: false };
    case "plugin":
      return { scope: "plugin", provider, manageable: false };
  }
}

interface ProviderSkillDiscovery {
  provider: SkillProvider;
  skills: DiscoveredSkill[];
}

function compareSkillsBy<
  T extends Pick<SkillSummary, "scope" | "name" | "filePath">,
>(providerKey: (skill: T) => string): (left: T, right: T) => number {
  return (left, right) =>
    SKILL_SCOPE_ORDER.indexOf(left.scope) -
      SKILL_SCOPE_ORDER.indexOf(right.scope) ||
    providerKey(left).localeCompare(providerKey(right)) ||
    left.name.localeCompare(right.name) ||
    left.filePath.localeCompare(right.filePath);
}

const compareSkillRegistrations = compareSkillsBy<SkillRegistration>(
  (skill) => skill.provider ?? "",
);

const compareSkillSummaries = compareSkillsBy<SkillSummary>((skill) =>
  skill.providers.join(","),
);

export function assembleSkillList(
  perProvider: readonly ProviderSkillDiscovery[],
): SkillRegistration[] {
  const registrations: SkillRegistration[] = [];
  for (const { provider, skills } of perProvider) {
    for (const skill of skills) {
      const mapped = mapSkillScope(provider, skill.rootKind, skill.filePath);
      registrations.push({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        provider: mapped.provider,
        scope: mapped.scope,
        pluginId: skill.pluginId,
        filePath: skill.filePath,
        manageable: mapped.manageable && !skill.linked,
        registrySkillId: null,
      });
    }
  }
  return firstPerIdentity(registrations, (skill) => skill.id).sort(
    compareSkillRegistrations,
  );
}

async function listServerOwnedSkills(
  deps: AppDeps,
): Promise<SkillRegistration[]> {
  return (
    await resolveServerOwnedSkillCatalogEntries({
      builtinSkillsRootPath: null,
      dataDir: deps.config.dataDir,
      logger: deps.logger,
      skillTreeRegistry: deps.skillTreeRegistry,
    })
  )
    .map(({ runtimeSource }): SkillRegistration | null => {
      if (runtimeSource.kind !== "tree") return null;
      const rootPath = path.join(
        resolveDataDirSkillsRootPath(deps.config.dataDir),
        runtimeSource.name,
      );
      const logicalPath = `${runtimeSource.name}/${runtimeSource.entryPath}`;
      return {
        id: skillRegistrationId("bb-data-dir", logicalPath),
        name: runtimeSource.name,
        description: runtimeSource.description,
        provider: null,
        scope: "bb-user",
        pluginId: null,
        filePath: path.join(rootPath, runtimeSource.entryPath),
        manageable: true,
        registrySkillId: readRegistrySkillProvenance(rootPath),
      };
    })
    .filter((skill): skill is SkillRegistration => skill !== null)
    .sort(compareSkillRegistrations);
}

async function listBbPluginSkills(deps: AppDeps): Promise<SkillRegistration[]> {
  return (await resolveSkillCatalog(deps))
    .map(({ provenance, runtimeSource }): SkillRegistration | null => {
      if (provenance.kind !== "plugin" || runtimeSource.kind !== "tree") {
        return null;
      }
      const rootPath = deps.skillTreeRegistry.resolve(runtimeSource.treeHash);
      if (rootPath === undefined) return null;
      const logicalPath = `${runtimeSource.name}/${runtimeSource.entryPath}`;
      return {
        id: skillRegistrationId(
          `bb-plugin:${provenance.pluginId}`,
          logicalPath,
        ),
        name: runtimeSource.name,
        description: runtimeSource.description,
        provider: null,
        scope: "plugin",
        pluginId: provenance.pluginId,
        filePath: path.join(rootPath, runtimeSource.entryPath),
        manageable: false,
        registrySkillId: null,
      };
    })
    .filter((skill): skill is SkillRegistration => skill !== null)
    .sort(compareSkillRegistrations);
}

async function listServerSkills(deps: AppDeps): Promise<SkillRegistration[]> {
  return [
    ...(await listServerOwnedSkills(deps)),
    ...(await listBbPluginSkills(deps)),
  ];
}

async function confirmServerSkillManageable(
  skill: SkillRegistration,
): Promise<void> {
  if (!skill.manageable) return;
  const directory = path.dirname(skill.filePath);
  const stats = await Promise.all(
    [path.dirname(directory), directory, skill.filePath].map((entry) =>
      fs.lstat(entry).catch(() => null),
    ),
  );
  skill.manageable = stats.every(
    (stat) => stat !== null && !stat.isSymbolicLink(),
  );
}

export interface ProjectSkillIndex {
  registrations: IndexedSkillRegistration[];
  entries: ListedSkillWithLegacyProvider[];
}

export type ProjectSkillIndexCache = AsyncTtlMemo<string, ProjectSkillIndex>;

export const PROJECT_SKILL_INDEX_TTL_MS = 5 * 60_000;

export function createProjectSkillIndexCache(
  options: { now?: () => number } = {},
): ProjectSkillIndexCache {
  return createAsyncTtlMemo({
    ttlMs: PROJECT_SKILL_INDEX_TTL_MS,
    maxEntries: 64,
    ...options,
  });
}

function workspaceSkillRegistrations(
  skills: readonly DiscoveredSkill[],
): SkillRegistration[] {
  return skills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    provider: null,
    scope: "bb-project",
    pluginId: null,
    filePath: skill.filePath,
    manageable: !skill.linked,
    registrySkillId: null,
  }));
}

function requireSkillHostId(workspace: CommandWorkspace): string {
  if (workspace.hostId === null) {
    throw new ApiError(
      409,
      "host_unavailable",
      "This skill's files are on a machine, and this server has no machine of its own",
    );
  }
  return workspace.hostId;
}

async function buildServerSkillIndex(
  deps: AppDeps,
): Promise<ProjectSkillIndex> {
  const registrations: IndexedSkillRegistration[] = [];
  for (const skill of await listServerSkills(deps)) {
    await confirmServerSkillManageable(skill);
    registrations.push({
      ...skill,
      realPath: await fs.realpath(skill.filePath).catch(() => skill.filePath),
      separateCopyDirs: [],
    });
  }
  return {
    registrations,
    entries: firstPerIdentity(
      registrations,
      (skill) => `${skill.name}\0${skill.realPath}`,
    ).map(
      ({
        provider,
        realPath: _realPath,
        separateCopyDirs: _separateCopyDirs,
        ...skill
      }) => ({
        ...skill,
        providers: [],
        provider,
      }),
    ),
  };
}

async function buildProjectSkillIndex(
  deps: AppDeps,
  args: { workspace: CommandWorkspace },
): Promise<ProjectSkillIndex> {
  const hostId = args.workspace.hostId;
  if (hostId === null) {
    return buildServerSkillIndex(deps);
  }
  const visibleProviderIds = new Set(
    (await listSystemProviderInfosForHost(deps, hostId)).map(
      (provider) => provider.id,
    ),
  );
  const skillProviders = deps.providerRegistry
    .list()
    .filter(
      (registration) =>
        visibleProviderIds.has(registration.info.id) &&
        providerHasNativeRootSurface(registration),
    );
  const [listing, serverSkills] = await Promise.all([
    listNativeRootSkills(deps, {
      registrations: skillProviders,
      sharedRoots: sharedSkillNativeRoots(deps),
      hostId,
      cwd: args.workspace.cwd,
    }),
    listServerSkills(deps),
  ]);
  const perProvider = listing.providers.map(
    ({ providerId, skills }): ProviderSkillDiscovery => ({
      provider: providerId,
      skills,
    }),
  );
  const sharedSkills = toResolvedSharedSkills(deps, listing.sharedSkills);
  const identities = new Map(sharedSkills.identities);
  for (const skills of [
    listing.workspaceSkills,
    ...perProvider.map((discovery) => discovery.skills),
  ]) {
    for (const skill of skills)
      identities.set(skill.id, {
        contentSha256: skill.contentSha256,
        realPath: skill.realPath,
      });
  }
  for (const skill of serverSkills) {
    await confirmServerSkillManageable(skill);
    const bytes = await fs.readFile(skill.filePath).catch(() => null);
    const realPath = await fs.realpath(skill.filePath).catch(() => null);
    if (bytes !== null && realPath !== null)
      identities.set(skill.id, {
        contentSha256: createHash("sha256").update(bytes).digest("hex"),
        realPath,
      });
  }
  const copyKey = (skill: { id: string; name: string }, realPath: string) =>
    skillCopyKey(
      skill.name,
      identities.get(skill.id)?.contentSha256 ?? realPath,
    );
  const copyGroups = providerSkillCopyGroups(perProvider);
  const registrations = [
    ...workspaceSkillRegistrations(listing.workspaceSkills),
    ...assembleSkillList(perProvider),
    ...sharedSkills.summaries,
    ...serverSkills,
  ]
    .sort(
      (left, right) =>
        Number(left.provider !== null) - Number(right.provider !== null) ||
        Number(left.scope.endsWith("project")) -
          Number(right.scope.endsWith("project")) ||
        compareSkillRegistrations(left, right),
    )
    .map((skill): IndexedSkillRegistration => {
      const realPath = identities.get(skill.id)?.realPath ?? skill.filePath;
      const separateCopyDirs =
        skill.provider === null || skill.scope === "plugin"
          ? []
          : (copyGroups.get(copyKey(skill, realPath))?.separateCopyDirs ?? []);
      return {
        ...skill,
        realPath,
        manageable: skill.manageable && separateCopyDirs.length === 0,
        separateCopyDirs,
      };
    });
  return {
    registrations,
    entries: firstPerIdentity(registrations, (skill) =>
      copyKey(skill, skill.realPath),
    ).map(
      ({
        provider,
        realPath,
        separateCopyDirs: _separateCopyDirs,
        ...skill
      }): ListedSkillWithLegacyProvider => {
        const providers =
          provider === null
            ? []
            : [
                ...(copyGroups.get(copyKey(skill, realPath))?.readers ?? [
                  provider,
                ]),
              ].sort((left, right) => left.localeCompare(right));
        const [soleReader, ...otherReaders] = providers;
        return {
          ...skill,
          providers,
          provider: otherReaders.length === 0 ? (soleReader ?? null) : null,
        };
      },
    ),
  };
}

function skillCopyKey(name: string, contentSha256: string): string {
  return `${name}\0${contentSha256}`;
}

interface SkillCopyGroup {
  readers: ReadonlySet<SkillProvider>;
  separateCopyDirs: readonly string[];
}

function providerSkillCopyGroups(
  perProvider: readonly ProviderSkillDiscovery[],
): Map<string, SkillCopyGroup> {
  const copies = new Map<
    string,
    { readers: Set<SkillProvider>; realPaths: Set<string> }
  >();
  for (const { provider, skills } of perProvider) {
    for (const skill of skills) {
      if (
        mapSkillScope(provider, skill.rootKind, skill.filePath).provider ===
        null
      ) {
        continue;
      }
      const key = skillCopyKey(skill.name, skill.contentSha256);
      const group = copies.get(key) ?? {
        readers: new Set(),
        realPaths: new Set(),
      };
      group.readers.add(provider);
      group.realPaths.add(skill.realPath);
      copies.set(key, group);
    }
  }
  return new Map(
    [...copies].map(([key, { readers, realPaths }]) => [
      key,
      {
        readers,
        separateCopyDirs:
          realPaths.size > 1 ? [...realPaths].map(hostPathDirname).sort() : [],
      },
    ]),
  );
}

function projectSkillIndex(
  deps: AppDeps,
  args: { workspace: CommandWorkspace; refresh: boolean },
): Promise<ProjectSkillIndex> {
  return deps.projectSkillIndexes.run(
    JSON.stringify([
      args.workspace.hostId,
      args.workspace.cwd,
      deps.providerRegistry.getRegistrationRevision(),
    ]),
    () => buildProjectSkillIndex(deps, { workspace: args.workspace }),
    { refresh: args.refresh },
  );
}

export async function listProjectSkills(
  deps: AppDeps,
  args: { workspace: CommandWorkspace },
): Promise<ListedSkillWithLegacyProvider[]> {
  return [
    ...(await projectSkillIndex(deps, { ...args, refresh: true })).entries,
  ].sort(compareSkillSummaries);
}

function isServerOwnedSkill(deps: AppDeps, skill: SkillRegistration): boolean {
  const skillDirectoryPath = path.dirname(skill.filePath);
  if (
    skill.scope === "plugin" &&
    skill.provider === null &&
    skill.pluginId !== null
  ) {
    return true;
  }
  if (skill.scope === "bb-user") {
    return (
      path.dirname(skillDirectoryPath) ===
      resolveDataDirSkillsRootPath(deps.config.dataDir)
    );
  }
  return (
    skill.scope === "bb-builtin" &&
    path.dirname(skillDirectoryPath) === deps.config.builtinSkillsRootPath
  );
}

function validateServerSkillRelativePath(relativePath: string): string[] {
  const segments = getRelativeHostPathSegments(relativePath);
  if (segments === null) {
    throw new ApiError(400, "invalid_path", "Invalid file path");
  }
  if (segments.some((segment) => segment.startsWith("."))) {
    throw new ApiError(404, "not_found", "Skill file not found");
  }
  return segments;
}

function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const relativePath = path.relative(rootPath, candidatePath);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}

async function resolveServerSkillFile(
  skill: SkillRegistration,
  relativePath: string,
): Promise<string> {
  const segments = validateServerSkillRelativePath(relativePath);
  const rootPath = path.dirname(skill.filePath);
  const candidatePath = path.join(rootPath, ...segments);
  const [realRootPath, realCandidatePath, candidateStat] = await Promise.all([
    fs.realpath(rootPath).catch(() => null),
    fs.realpath(candidatePath).catch(() => null),
    fs.lstat(candidatePath).catch(() => null),
  ]);
  if (
    realRootPath === null ||
    realCandidatePath === null ||
    candidateStat === null ||
    !candidateStat.isFile() ||
    candidateStat.isSymbolicLink() ||
    !isPathWithinRoot(realCandidatePath, realRootPath)
  ) {
    throw new ApiError(404, "not_found", "Skill file not found");
  }
  return realCandidatePath;
}

async function listServerSkillFiles(
  skill: SkillRegistration,
): Promise<{ files: string[]; truncated: boolean }> {
  const rootPath = path.dirname(skill.filePath);
  const files: string[] = [];
  let truncated = false;
  async function walk(currentPath: string): Promise<void> {
    const entries = await fs
      .readdir(currentPath, { withFileTypes: true })
      .catch(() => null);
    if (entries === null) return;
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (files.length >= SERVER_SKILL_FILE_LIMIT) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const entryPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
        if (truncated) return;
      } else if (entry.isFile()) {
        files.push(
          path.relative(rootPath, entryPath).split(path.sep).join("/"),
        );
      }
    }
  }
  await walk(rootPath);
  if (!files.includes(SKILL_FILE_NAME)) files.push(SKILL_FILE_NAME);
  files.sort((left, right) => {
    if (left === SKILL_FILE_NAME) return -1;
    if (right === SKILL_FILE_NAME) return 1;
    return left.localeCompare(right);
  });
  return { files, truncated };
}

async function resolveProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
    freshness: "listed" | "current";
  },
): Promise<IndexedSkillRegistration> {
  const serverSkill = (await listServerSkills(deps)).find(
    (skill) => skill.id === args.skillId,
  );
  if (serverSkill !== undefined) {
    await confirmServerSkillManageable(serverSkill);
    return {
      ...serverSkill,
      realPath: await fs
        .realpath(serverSkill.filePath)
        .catch(() => serverSkill.filePath),
      separateCopyDirs: [],
    };
  }
  const find = async (refresh: boolean) =>
    (
      await projectSkillIndex(deps, { workspace: args.workspace, refresh })
    ).registrations.find((skill) => skill.id === args.skillId);
  const refresh = args.freshness === "current";
  const match =
    (await find(refresh)) ?? (refresh ? undefined : await find(true));
  if (!match) {
    throw new ApiError(404, "not_found", "Skill not found");
  }
  return match;
}

export async function listProjectSkillFiles(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
  },
): Promise<{ files: string[]; truncated: boolean }> {
  const skill = await resolveProjectSkill(deps, {
    ...args,
    freshness: "listed",
  });
  if (isServerOwnedSkill(deps, skill)) {
    return listServerSkillFiles(skill);
  }
  const rootPath = hostPathDirname(skill.filePath);
  const result = await callHostRetryableOnlineRpc(deps, {
    hostId: requireSkillHostId(args.workspace),
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.list_files",
      followRootSymlink: true,
      path: rootPath,
      limit: 200,
      includeHidden: SKILL_PATH_LIST_INCLUDE_HIDDEN,
      respectGitIgnore: false,
      excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
    },
  });
  const files = [
    ...new Set([SKILL_FILE_NAME, ...result.files.map((file) => file.path)]),
  ].sort((left, right) => {
    if (left === "SKILL.md") return -1;
    if (right === "SKILL.md") return 1;
    return left.localeCompare(right);
  });
  return { files, truncated: result.truncated };
}

export async function readProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    path: string;
    workspace: CommandWorkspace;
  },
): Promise<{ content: string; revision: string }> {
  const skill = await resolveProjectSkill(deps, {
    ...args,
    freshness: "listed",
  });
  if (isServerOwnedSkill(deps, skill)) {
    const filePath =
      args.path === SKILL_FILE_NAME
        ? skill.realPath
        : await resolveServerSkillFile(skill, args.path);
    const stat = await fs.stat(filePath);
    if (stat.size > SERVER_SKILL_CONTENT_LIMIT_BYTES) {
      throw new ApiError(413, "file_too_large", "Skill file is too large");
    }
    const contents = await fs.readFile(filePath);
    return {
      content: contents.toString("utf8"),
      revision: createHash("sha256").update(contents).digest("hex"),
    };
  }
  const rootPath = hostPathDirname(
    args.path === SKILL_FILE_NAME ? skill.realPath : skill.filePath,
  );
  const result = await callHostRetryableOnlineRpc(deps, {
    hostId: requireSkillHostId(args.workspace),
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.read_file",
      path:
        args.path === SKILL_FILE_NAME
          ? skill.realPath
          : joinHostPathSegments(
              rootPath,
              ...validateServerSkillRelativePath(args.path),
            ),
      rootPath,
      followRootSymlink: true,
    },
  }).catch(remapDaemonFileRouteError);
  const content = requireDaemonFileContentResult(result);
  return {
    content:
      content.contentEncoding === "utf8"
        ? content.content
        : Buffer.from(content.content, "base64").toString("utf8"),
    revision: content.sha256,
  };
}

function refuseSeparateCopies(
  skill: IndexedSkillRegistration,
  action: "edited" | "deleted",
): void {
  if (skill.separateCopyDirs.length === 0) return;
  throw new ApiError(
    403,
    "forbidden",
    `"${skill.name}" cannot be ${action} in bb: its providers load separate identical copies from ${skill.separateCopyDirs.join(", ")}. Change each copy in its provider's skills folder.`,
  );
}

export async function writeProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    content: string;
    revision: string;
    workspace: CommandWorkspace;
  },
): Promise<{ filePath: string; revision: string }> {
  const skill = await resolveProjectSkill(deps, {
    ...args,
    freshness: "current",
  });
  refuseSeparateCopies(skill, "edited");
  const editableScope = editableSkillScopeSchema.safeParse(skill.scope);
  if (!skill.manageable || !editableScope.success) {
    throw new ApiError(
      403,
      "forbidden",
      "Bundled skills cannot be edited in bb",
    );
  }
  if (editableScope.data === "bb-project" && args.workspace.cwd === null) {
    throw new ApiError(
      409,
      "invalid_request",
      "No folder resolved for this project's skills",
    );
  }
  if (editableScope.data === "bb-user" && isServerOwnedSkill(deps, skill)) {
    const skillFilePath = await resolveServerSkillFile(skill, SKILL_FILE_NAME);
    const result = await replaceFile({
      contents: Buffer.from(args.content, "utf8"),
      expectedSha256: args.revision,
      path: skillFilePath,
    });
    if (result.outcome === "conflict") {
      throw new ApiError(409, "conflict", "Skill changed before it was saved");
    }
    return { filePath: skillFilePath, revision: result.sha256 };
  }
  if (editableScope.data !== "bb-user" && editableScope.data !== "bb-project") {
    const result = await callHostOnlineRpcForWork(deps, {
      hostId: requireSkillHostId(args.workspace),
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.write_file",
        path: skill.filePath,
        rootPath: hostPathDirname(skill.filePath),
        content: args.content,
        contentEncoding: "utf8",
        createParents: false,
        expectedSha256: args.revision,
      },
    });
    if (result.outcome !== "written") {
      throw new ApiError(409, "conflict", "Skill changed before it was saved");
    }
    return { filePath: skill.filePath, revision: result.sha256 };
  }
  const result = await callHostOnlineRpcForWork(deps, {
    hostId: requireSkillHostId(args.workspace),
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.write_skill",
      scope: editableScope.data,
      name: skill.name,
      cwd: args.workspace.cwd,
      content: args.content,
      expectedSha256: args.revision,
    },
  });
  if (result.outcome === "conflict") {
    throw new ApiError(409, "conflict", "Skill changed before it was saved");
  }
  return { filePath: result.filePath, revision: result.sha256 };
}

export async function deleteProjectSkill(
  deps: AppDeps,
  args: {
    skillId: string;
    workspace: CommandWorkspace;
  },
): Promise<string> {
  const skill = await resolveProjectSkill(deps, {
    ...args,
    freshness: "current",
  });
  refuseSeparateCopies(skill, "deleted");
  const editableScope = editableSkillScopeSchema.safeParse(skill.scope);
  if (!skill.manageable || !editableScope.success) {
    throw new ApiError(
      403,
      "forbidden",
      "Bundled skills cannot be deleted in bb",
    );
  }
  if (editableScope.data === "bb-project" && args.workspace.cwd === null) {
    throw new ApiError(
      409,
      "invalid_request",
      "No folder resolved for this project's skills",
    );
  }
  if (editableScope.data === "bb-user" && isServerOwnedSkill(deps, skill)) {
    const skillsRootPath = resolveDataDirSkillsRootPath(deps.config.dataDir);
    const skillDirectoryPath = path.dirname(skill.filePath);
    const [realRootPath, realSkillPath] = await Promise.all([
      fs.realpath(skillsRootPath).catch(() => null),
      fs.realpath(skillDirectoryPath).catch(() => null),
    ]);
    if (
      realRootPath === null ||
      realSkillPath === null ||
      realSkillPath !==
        path.join(realRootPath, path.basename(skillDirectoryPath))
    ) {
      throw new ApiError(404, "not_found", "Skill not found");
    }
    const skillFileStat = await fs
      .lstat(path.join(realSkillPath, SKILL_FILE_NAME))
      .catch(() => null);
    if (
      skillFileStat === null ||
      !skillFileStat.isFile() ||
      skillFileStat.isSymbolicLink()
    ) {
      throw new ApiError(404, "not_found", "Skill not found");
    }
    await fs.rm(realSkillPath, { recursive: true, force: false });
    return realSkillPath;
  }
  let daemonName = skill.name;
  let rootPath: string | null = null;
  if (editableScope.data !== "bb-user" && editableScope.data !== "bb-project") {
    const skillDirPath = hostPathDirname(skill.filePath);
    daemonName = hostPathBasename(skillDirPath);
    rootPath = hostPathDirname(skillDirPath);
  }
  const result = await callHostOnlineRpcForWork(deps, {
    hostId: requireSkillHostId(args.workspace),
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.delete_skill",
      scope: editableScope.data,
      name: daemonName,
      cwd: args.workspace.cwd,
      rootPath,
    },
  });
  return result.deletedPath;
}
