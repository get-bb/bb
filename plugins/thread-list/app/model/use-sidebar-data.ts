import { createContext, useContext, useMemo } from "react";
import { useAtomValue } from "jotai";
import {
  sidebarShowArchivedAtom,
  sidebarThreadLifecyclesAtom,
  sidebarOrganizationModeAtom,
  sidebarGroupThreadsByEnvironmentAtom,
  sidebarGroupByReadStatusAtom,
  sidebarChronologicalSortAtom,
  sidebarSortDirectionAtom,
} from "../preferences/atoms.js";
import { usePreferencesReady } from "../preferences/PreferencesSync.js";
import { ThreadsView } from "@get-bb/plugin";
import {
  type SidebarProject as PluginSidebarProject,
  type SidebarSection,
  type SidebarThread as PluginSidebarThread,
  type SidebarThreadsState,
} from "@get-bb/plugin/ui";
import type { SidebarThread } from "./sidebar-thread.js";

export interface SidebarProject {
  id: string;
  name: string;
  href: string;
  settingsHref: string;
  isPersonal: boolean;
  threads: SidebarThread[];
}

export interface SidebarHost {
  id: string;
  name: string;
}

export interface SidebarData {
  status: SidebarThreadsState["status"];
  sections: readonly SidebarSection[];
  projects: SidebarProject[];
  personalProject: SidebarProject | null;
  hostsById: ReadonlyMap<string, SidebarHost>;
  projectNamesById: ReadonlyMap<string, string>;
}

function sameElements<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sameHosts(
  left: ReadonlyMap<string, SidebarHost>,
  right: ReadonlyMap<string, SidebarHost>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, host] of left) {
    const other = right.get(id);
    if (other === undefined || other.name !== host.name) return false;
  }
  return true;
}

function sameProjectNames(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, name] of left) {
    if (right.get(id) !== name) return false;
  }
  return true;
}

function sameProjectShape(
  previous: SidebarProject,
  project: PluginSidebarProject,
): boolean {
  return (
    previous.id === project.id &&
    previous.name === project.name &&
    previous.href === project.href &&
    previous.settingsHref === project.settingsHref &&
    previous.isPersonal === project.isPersonal
  );
}

const EMPTY_THREADS: SidebarThread[] = [];
const EMPTY_HOSTS: readonly SidebarHost[] = [];

export function buildSidebarData(
  status: SidebarThreadsState["status"],
  threads: readonly PluginSidebarThread[],
  projects: readonly PluginSidebarProject[],
  sections: readonly SidebarSection[],
  hosts: readonly SidebarHost[] = [],
  previous: SidebarData | null = null,
): SidebarData {
  const threadsByProjectId = new Map<string, SidebarThread[]>();
  const hostsById = new Map(hosts.map((host) => [host.id, host]));
  for (const thread of threads) {
    const bucket = threadsByProjectId.get(thread.projectId);
    if (bucket === undefined) {
      threadsByProjectId.set(thread.projectId, [thread]);
    } else {
      bucket.push(thread);
    }
    if (thread.host !== null && !hostsById.has(thread.host.id)) {
      hostsById.set(thread.host.id, thread.host);
    }
  }
  const previousProjectsById = new Map(
    previous?.projects.map((project) => [project.id, project]) ?? [],
  );
  const groupedProjects = projects.map<SidebarProject>((project) => {
    const bucket = threadsByProjectId.get(project.id) ?? EMPTY_THREADS;
    const before = previousProjectsById.get(project.id);
    if (
      before !== undefined &&
      sameProjectShape(before, project) &&
      sameElements(before.threads, bucket)
    ) {
      return before;
    }
    return {
      id: project.id,
      name: project.name,
      href: project.href,
      settingsHref: project.settingsHref,
      isPersonal: project.isPersonal,
      threads:
        before !== undefined && sameElements(before.threads, bucket)
          ? before.threads
          : bucket,
    };
  });
  const sharedProjects =
    previous !== null && sameElements(previous.projects, groupedProjects)
      ? previous.projects
      : groupedProjects;
  const projectNamesById = new Map(
    projects.map((project) => [project.id, project.name]),
  );
  return {
    status,
    sections,
    projects: sharedProjects,
    personalProject:
      sharedProjects.find((project) => project.isPersonal) ?? null,
    hostsById:
      previous !== null && sameHosts(previous.hostsById, hostsById)
        ? previous.hostsById
        : hostsById,
    projectNamesById:
      previous !== null &&
      sameProjectNames(previous.projectNamesById, projectNamesById)
        ? previous.projectNamesById
        : projectNamesById,
  };
}

interface SidebarDataCacheEntry {
  status: SidebarThreadsState["status"];
  threads: readonly PluginSidebarThread[];
  projects: readonly PluginSidebarProject[];
  sections: readonly SidebarSection[];
  hosts: readonly SidebarHost[];
  data: SidebarData;
}

let sidebarDataCache: SidebarDataCacheEntry | null = null;

export function getSidebarData(state: SidebarThreadsState): SidebarData {
  const cached = sidebarDataCache;
  const hosts = state.hosts ?? EMPTY_HOSTS;
  if (
    cached !== null &&
    cached.status === state.status &&
    cached.threads === state.threads &&
    cached.projects === state.projects &&
    cached.sections === state.sections &&
    cached.hosts === hosts
  ) {
    return cached.data;
  }
  const data = buildSidebarData(
    state.status,
    state.threads,
    state.projects,
    state.sections,
    hosts,
    cached?.data ?? null,
  );
  sidebarDataCache = {
    status: state.status,
    threads: state.threads,
    projects: state.projects,
    sections: state.sections,
    hosts,
    data,
  };
  return data;
}

export function resetSidebarDataCacheForTest(): void {
  sidebarDataCache = null;
}

export const SidebarProjectNamesContext = createContext<
  ReadonlyMap<string, string>
>(new Map());

export function useSidebarProjectName(
  projectId: string | null,
): string | undefined {
  const projectNamesById = useContext(SidebarProjectNamesContext);
  return projectId === null ? undefined : projectNamesById.get(projectId);
}

function usePaginatesActiveThreads(): boolean {
  const lifecycles = useAtomValue(sidebarThreadLifecyclesAtom);
  const mode = useAtomValue(sidebarOrganizationModeAtom);
  const groupEnvironments = useAtomValue(sidebarGroupThreadsByEnvironmentAtom);
  const groupUnread = useAtomValue(sidebarGroupByReadStatusAtom);
  const sort = useAtomValue(sidebarChronologicalSortAtom);
  const direction = useAtomValue(sidebarSortDirectionAtom);
  return (
    !lifecycles.includes("archived") &&
    mode === "chronological" &&
    (sort === "updated" || sort === "none") &&
    direction !== "ascending" &&
    !groupEnvironments &&
    !groupUnread
  );
}

export function useSidebarData() {
  const lifecycles = useAtomValue(sidebarThreadLifecyclesAtom);
  const preferencesReady = usePreferencesReady();
  const paginateActive = usePaginatesActiveThreads();
  const state = ThreadsView.useSidebar({
    lifecycles,
    enabled: preferencesReady,
    paginateActive,
  });
  return useMemo(
    () => ({
      ...getSidebarData(state),
      archived: state.archived,
      page: state.page,
    }),
    [state],
  );
}

const ARCHIVED_LIFECYCLE = ["archived"] as const;

export function useSidebarArchivedThreads(): SidebarThreadsState {
  const open = useAtomValue(sidebarShowArchivedAtom);
  const preferencesReady = usePreferencesReady();
  const paginateActive = usePaginatesActiveThreads();
  return ThreadsView.useSidebar({
    lifecycles: ARCHIVED_LIFECYCLE,
    enabled: open && preferencesReady,
    paginateActive,
  });
}

export function useSidebarMachineHosts(
  hostsById: ReadonlyMap<string, SidebarHost>,
): SidebarHost[] {
  return useMemo(() => [...hostsById.values()], [hostsById]);
}
