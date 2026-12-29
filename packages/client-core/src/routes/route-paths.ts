import { PERSONAL_PROJECT_ID } from "@bb/domain";

export const APP_ROOT_ROUTE_PATH = "/";
export const AUTH_CALLBACK_ROUTE_PATH = "/auth/callback";
export const SETTINGS_ROUTE_PATH = "/settings";
export const SETTINGS_SECTION_ROUTE_PATH = "/settings/:section";
export const SETTINGS_PLUGINS_ROUTE_PATH = "/settings/plugins";
export const SETTINGS_PLUGIN_ROUTE_PATH = "/settings/plugins/:pluginId";
export const SETTINGS_MACHINE_ROUTE_PATH = "/settings/machines/:hostId";
export const SETTINGS_PROJECT_ROUTE_PATH = "/settings/projects/:projectId";
export const PLUGINS_ROUTE_PATH = "/plugins";
export const PLUGIN_DETAIL_ROUTE_PATH = "/plugins/:pluginId";
export const LEGACY_MARKETPLACE_ROUTE_PATH =
  "/plugins/bb--marketplace/browse/*";
export const SKILLS_PLUGIN_ID = "bb--skills";
export const SKILLS_ROUTE_PATH = "/skills";
export const LEGACY_SHORT_SKILL_DETAIL_ROUTE_PATH = "/skills/:skillId";
export const SKILL_DETAIL_ROUTE_PATH = "/skills/library/:skillId";
export const REGISTRY_SKILLS_ROUTE_PATH = "/skills/registry";
export const REGISTRY_SKILL_DETAIL_ROUTE_PATH =
  "/skills/registry/:registrySkillId";
export const TOOLS_ROUTE_PATH = "/extensions";
export const TOOLS_SKILLS_ROUTE_PATH = "/extensions/skills";
export const TOOLS_SKILL_DETAIL_ROUTE_PATH =
  "/extensions/skills/library/:skillId";
export const LEGACY_TOOLS_SKILL_DETAIL_ROUTE_PATH =
  "/extensions/skills/installed/:skillId";
export const TOOLS_REGISTRY_SKILLS_ROUTE_PATH = "/extensions/skills/registry";
export const TOOLS_REGISTRY_SKILL_DETAIL_ROUTE_PATH =
  "/extensions/skills/registry/:registrySkillId";
export const TOOLS_PLUGINS_ROUTE_PATH = "/extensions/plugins";
export const TOOLS_PLUGIN_BROWSE_ROUTE_PATH = "/extensions/plugins/browse";
export const TOOLS_PLUGIN_DETAIL_ROUTE_PATH = "/extensions/plugins/:pluginId";
export const LEGACY_TOOLS_PREFIX_ROUTE_PATH = "/tools";
export const LEGACY_TOOLS_SPLAT_ROUTE_PATH = "/tools/*";
export const LEGACY_TOOLS_AUTOMATIONS_ROUTE_PATH = "/tools/automations";
export const LEGACY_TOOLS_AUTOMATION_BROWSE_ROUTE_PATH =
  "/tools/automations/browse";
export const LEGACY_TOOLS_AUTOMATION_DETAIL_ROUTE_PATH =
  "/tools/automations/:projectId/:automationId";
export const LEGACY_TOOLS_AUTOMATION_EDIT_ROUTE_PATH =
  "/tools/automations/:projectId/:automationId/edit";
export const LEGACY_AUTOMATIONS_ROUTE_PATH = "/automations";
export const LEGACY_AUTOMATION_DETAIL_ROUTE_PATH =
  "/automations/:projectId/:automationId";
export const AUTOMATIONS_PLUGIN_ID = "automations";
export const AUTOMATIONS_ROUTE_PATH = "/plugins/automations/automations";
export const AUTOMATIONS_BROWSE_ROUTE_PATH =
  "/plugins/automations/automations/browse";
export const AUTOMATION_DETAIL_ROUTE_PATH =
  "/plugins/automations/automations/:projectId/:automationId";
export const AUTOMATION_EDIT_ROUTE_PATH =
  "/plugins/automations/automations/:projectId/:automationId/edit";
const ROOT_COMPOSE_ROUTE_PATH = APP_ROOT_ROUTE_PATH;
export const LEGACY_PROJECT_COMPOSE_ROUTE_PATH = "/projects/:projectId";
export const PROJECTLESS_ARCHIVED_ROUTE_PATH = "/archived";
export const PROJECTLESS_THREAD_DETAIL_ROUTE_PATH = "/threads/:threadId";
export const LEGACY_PROJECT_SETTINGS_ROUTE_PATH =
  "/projects/:projectId/settings";
export const PROJECT_ARCHIVED_ROUTE_PATH = "/projects/:projectId/archived";
export const THREAD_DETAIL_ROUTE_PATH =
  "/projects/:projectId/threads/:threadId";
export const PLUGIN_PANEL_ROUTE_PATH = "/plugins/:pluginId/:panelPath/*";

export interface ThreadRoutePathArgs {
  projectId: string;
  threadId: string;
}

export function isProjectlessProjectId(
  projectId: string | null | undefined,
): boolean {
  return projectId === PERSONAL_PROJECT_ID;
}

export function getRootComposeRoutePath(): string {
  return ROOT_COMPOSE_ROUTE_PATH;
}

export function getLegacyProjectComposeRoutePath(projectId: string): string {
  return `/projects/${projectId}`;
}

export function getProjectComposeRoutePath(projectId: string): string {
  return isProjectlessProjectId(projectId)
    ? getRootComposeRoutePath()
    : getLegacyProjectComposeRoutePath(projectId);
}

export function getSkillsRoutePath(): string {
  return getPluginPanelRoutePath({
    pluginId: SKILLS_PLUGIN_ID,
    path: "library",
  });
}

export function getRegistrySkillsRoutePath(): string {
  return `${getSkillsRoutePath()}/registry`;
}

interface SkillDetailRoutePathArgs {
  skillId: string;
}

export function getSkillDetailRoutePath({
  skillId,
}: SkillDetailRoutePathArgs): string {
  return `${getSkillsRoutePath()}/skill/${encodeURIComponent(skillId)}`;
}

interface RegistrySkillDetailRoutePathArgs {
  registrySkillId: string;
}

export function getRegistrySkillDetailRoutePath({
  registrySkillId,
}: RegistrySkillDetailRoutePathArgs): string {
  return `${getRegistrySkillsRoutePath()}/${encodeURIComponent(registrySkillId)}`;
}

export function getSkillsLibraryRoutePath(): string {
  return `${getSkillsRoutePath()}/my-skills`;
}

export function getInstalledPluginsRoutePath(): string {
  return `${PLUGINS_ROUTE_PATH}?view=installed`;
}

export function getPluginsRoutePath(): string {
  return PLUGINS_ROUTE_PATH;
}

interface PluginDetailRoutePathArgs {
  pluginId: string;
  view?: "installed";
}

export function getPluginDetailRoutePath({
  pluginId,
  view,
}: PluginDetailRoutePathArgs): string {
  const path = `${PLUGINS_ROUTE_PATH}/${encodeURIComponent(pluginId)}`;
  return view === "installed"
    ? `${SETTINGS_PLUGINS_ROUTE_PATH}/${encodeURIComponent(pluginId)}?view=installed`
    : path;
}

export function getAutomationsRoutePath(): string {
  return AUTOMATIONS_ROUTE_PATH;
}

interface AutomationDetailRoutePathArgs {
  projectId: string;
  automationId: string;
}

export function getAutomationDetailRoutePath({
  projectId,
  automationId,
}: AutomationDetailRoutePathArgs): string {
  return `${AUTOMATIONS_ROUTE_PATH}/${encodeURIComponent(
    projectId,
  )}/${encodeURIComponent(automationId)}`;
}

export function getAutomationEditRoutePath(
  args: AutomationDetailRoutePathArgs,
): string {
  return `${getAutomationDetailRoutePath(args)}/edit`;
}

interface PluginPanelRoutePathArgs {
  pluginId: string;
  path: string;
  subPath?: string;
}

export function getPluginPanelRoutePath({
  pluginId,
  path,
  subPath = "",
}: PluginPanelRoutePathArgs): string {
  return pluginPanelRoute(
    pluginId,
    path,
    subPath
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment)),
  );
}

interface PluginPanelUrlRoutePathArgs {
  pluginId: string;
  path: string;
  urlSubPath: string;
}

export function getPluginPanelRoutePathFromUrlSubPath({
  pluginId,
  path,
  urlSubPath,
}: PluginPanelUrlRoutePathArgs): string {
  return urlSubPath === ""
    ? pluginPanelRoute(pluginId, path, [])
    : pluginPanelRoute(pluginId, path, urlSubPath.split("/"));
}

function pluginPanelRoute(
  pluginId: string,
  path: string,
  encodedSegments: readonly string[],
): string {
  const root = `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(path)}`;
  const kept = encodedSegments.filter((segment) => !isDotSegment(segment));
  return kept.length > 0 ? `${root}/${kept.join("/")}` : root;
}

function isDotSegment(encodedSegment: string): boolean {
  const segment = encodedSegment.toLowerCase().replaceAll("%2e", ".");
  return segment === "." || segment === "..";
}

const MESSAGE_LINK_PARAM = "msg";

export interface ThreadLocationPathArgs {
  threadId: string;
  projectId?: string;
  messageSeq?: number;
}

export interface MessageLinkTarget {
  threadId: string;
  seq: number;
}

const THREAD_ROUTE_PATHNAME_PATTERN =
  /^\/(?:projects\/[^/]+\/)?threads\/([^/]+)\/?$/;
const MESSAGE_LINK_SEQ_PATTERN = /^(0|[1-9]\d*)$/;

export function getThreadLocationPath({
  threadId,
  projectId,
  messageSeq,
}: ThreadLocationPathArgs): string {
  const path =
    projectId === undefined || isProjectlessProjectId(projectId)
      ? `/threads/${threadId}`
      : `/projects/${projectId}/threads/${threadId}`;
  return messageSeq === undefined
    ? path
    : `${path}#${MESSAGE_LINK_PARAM}=${messageSeq}`;
}

export function parseMessageLink(href: string): MessageLinkTarget | null {
  let url: URL;
  try {
    url = new URL(href, "http://message-link.invalid");
  } catch {
    return null;
  }
  const encodedThreadId = THREAD_ROUTE_PATHNAME_PATTERN.exec(url.pathname)?.[1];
  const seq = new URLSearchParams(url.hash.slice(1)).get(MESSAGE_LINK_PARAM);
  if (
    encodedThreadId === undefined ||
    seq === null ||
    !MESSAGE_LINK_SEQ_PATTERN.test(seq)
  ) {
    return null;
  }
  try {
    return { threadId: decodeURIComponent(encodedThreadId), seq: Number(seq) };
  } catch {
    return null;
  }
}

export const ROUTE_PATTERNS: readonly string[] = [
  APP_ROOT_ROUTE_PATH,
  AUTH_CALLBACK_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_PROJECT_ROUTE_PATH,
  SETTINGS_PLUGINS_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  PLUGINS_ROUTE_PATH,
  PLUGIN_DETAIL_ROUTE_PATH,
  SKILLS_ROUTE_PATH,
  SKILL_DETAIL_ROUTE_PATH,
  LEGACY_SHORT_SKILL_DETAIL_ROUTE_PATH,
  REGISTRY_SKILLS_ROUTE_PATH,
  REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_ROUTE_PATH,
  TOOLS_SKILLS_ROUTE_PATH,
  TOOLS_SKILL_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_REGISTRY_SKILLS_ROUTE_PATH,
  TOOLS_REGISTRY_SKILL_DETAIL_ROUTE_PATH,
  TOOLS_PLUGINS_ROUTE_PATH,
  TOOLS_PLUGIN_BROWSE_ROUTE_PATH,
  TOOLS_PLUGIN_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_PREFIX_ROUTE_PATH,
  LEGACY_TOOLS_SPLAT_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATIONS_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_BROWSE_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_DETAIL_ROUTE_PATH,
  LEGACY_TOOLS_AUTOMATION_EDIT_ROUTE_PATH,
  LEGACY_AUTOMATIONS_ROUTE_PATH,
  LEGACY_AUTOMATION_DETAIL_ROUTE_PATH,
  AUTOMATIONS_ROUTE_PATH,
  AUTOMATIONS_BROWSE_ROUTE_PATH,
  AUTOMATION_DETAIL_ROUTE_PATH,
  AUTOMATION_EDIT_ROUTE_PATH,
  LEGACY_PROJECT_COMPOSE_ROUTE_PATH,
  PROJECTLESS_ARCHIVED_ROUTE_PATH,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
  PROJECT_ARCHIVED_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  THREAD_DETAIL_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
];

export function stripRoutePathSuffix(path: string): string {
  const queryIndex = path.indexOf("?");
  const hashIndex = path.indexOf("#");
  const suffixIndex =
    queryIndex === -1
      ? hashIndex
      : hashIndex === -1
        ? queryIndex
        : Math.min(queryIndex, hashIndex);
  return suffixIndex === -1 ? path : path.slice(0, suffixIndex);
}
