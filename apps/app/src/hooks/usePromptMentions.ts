import { useMemo } from "react";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import {
  buildProjectMentionSuggestions,
  buildSectionMentionSuggestions,
  type NamedMentionCandidate,
} from "./namedMentionSuggestions";
import { buildPathMentionSuggestions } from "./pathMentionSuggestions";
import { buildPluginMentionSuggestions } from "./pluginMentionSuggestions";
import type { PluginMentionSearchEntry } from "./cache-owners/plugin-cache-owner";
import {
  usePluginContributions,
  usePluginMentionSearch,
} from "./queries/plugin-contribution-queries";
import type { PluginMentionSearchGroup } from "./queries/plugin-contribution-requests";
import { useSidebarNavigation } from "./queries/sidebar-navigation-query";
import { useThreadMentionCandidates } from "./queries/thread-queries";
import { buildThreadMentionSuggestions } from "./threadMentionSuggestions";
import { useResolveThreadTitle } from "@/components/mentions/ThreadTitleMentions";
import {
  usePathSuggestions,
  PATH_SUGGESTION_DEBOUNCE_MS,
} from "./usePathSuggestions";
import { useDebouncedValue } from "./useDebouncedValue";
import {
  DEFAULT_PLUGIN_MENTION_TRIGGER,
  PLUGIN_MENTION_TRIGGER_VALUES,
  type OrderedMentionSuggestions,
  type PluginMentionTrigger,
} from "@bb/client-core";
import { buildPromptMentionResults } from "./promptMentionCandidates";

const PROMPT_MENTION_SOURCE_LIMIT = 8;

export interface PromptMentionSource {
  projectId: string | undefined;
  currentThreadId?: string;
  threadStorageThreadId?: string;
  environmentId: string | null;
  hostId?: string | null;
}

interface PromptMentionQuery {
  text: string;
  trigger: PluginMentionTrigger;
}

interface UsePromptMentionsResult {
  results: OrderedMentionSuggestions;
  isLoading: boolean;
  isRefreshing: boolean;
  isError: boolean;
}

function buildProjectNamesById(
  sidebarNavigation: SidebarBootstrapResponse | undefined,
): ReadonlyMap<string, string> {
  const projectNamesById = new Map<string, string>();
  if (!sidebarNavigation) {
    return projectNamesById;
  }

  for (const project of sidebarNavigation.projects) {
    projectNamesById.set(project.id, project.name);
  }
  return projectNamesById;
}

function buildProjectMentionCandidates(
  sidebarNavigation: SidebarBootstrapResponse | undefined,
): NamedMentionCandidate[] {
  if (!sidebarNavigation) {
    return [];
  }

  return [...sidebarNavigation.projects, sidebarNavigation.personalProject].map(
    (project) => ({ id: project.id, name: project.name }),
  );
}

function buildSectionMentionCandidates(
  sidebarNavigation: SidebarBootstrapResponse | undefined,
): NamedMentionCandidate[] {
  return (
    sidebarNavigation?.sections.map((section) => ({
      id: section.id,
      name: section.name,
    })) ?? []
  );
}

function buildPluginMentionTriggers(
  providers: readonly { triggers: readonly PluginMentionTrigger[] }[],
): PluginMentionTrigger[] {
  const enabled = new Set<PluginMentionTrigger>([
    DEFAULT_PLUGIN_MENTION_TRIGGER,
  ]);
  for (const provider of providers) {
    for (const trigger of provider.triggers) {
      enabled.add(trigger);
    }
  }
  return PLUGIN_MENTION_TRIGGER_VALUES.filter((trigger) =>
    enabled.has(trigger),
  );
}

function orderMentionGroups(
  entries: readonly PluginMentionSearchEntry[],
  providers: readonly { pluginId: string; id: string }[],
): PluginMentionSearchGroup[] {
  const rank = (group: PluginMentionSearchGroup) => {
    const index = providers.findIndex(
      (provider) =>
        provider.pluginId === group.pluginId &&
        provider.id === group.providerId,
    );
    return index === -1 ? providers.length : index;
  };
  return entries.map((entry) => entry.group).sort((a, b) => rank(a) - rank(b));
}

export function usePromptMentionTriggers(): readonly PluginMentionTrigger[] {
  const mentionProviders = usePluginContributions().data?.mentionProviders;
  return useMemo(
    () => buildPluginMentionTriggers(mentionProviders ?? []),
    [mentionProviders],
  );
}

export function usePromptMentions(
  options: PromptMentionSource,
  mention: PromptMentionQuery | null,
): UsePromptMentionsResult {
  const projectId = options.projectId;
  const query = mention?.text ?? null;
  const trigger = mention?.trigger ?? DEFAULT_PLUGIN_MENTION_TRIGGER;
  const includeBuiltInSources = trigger === DEFAULT_PLUGIN_MENTION_TRIGGER;
  const hasQuery = (query?.trim().length ?? 0) > 0;
  const trimmedQuery = query?.trim() ?? "";

  const pathSearch = usePathSuggestions({
    projectId,
    query: includeBuiltInSources ? query : null,
    limit: PROMPT_MENTION_SOURCE_LIMIT,
    environmentId: options.environmentId,
    hostId: options.hostId,
    currentThreadId: options.threadStorageThreadId,
    includeDirectories: true,
    includeExtraFolders: true,
  });
  const projectNamesQuery = useSidebarNavigation({
    enabled: includeBuiltInSources && hasQuery,
  });
  const threadsQuery = useThreadMentionCandidates({
    enabled: includeBuiltInSources && hasQuery,
  });
  const pluginContributions = usePluginContributions();
  const hasMentionProviders =
    pluginContributions.data?.mentionProviders.some((provider) =>
      provider.triggers.includes(trigger),
    ) ?? false;
  const debouncedQuery = useDebouncedValue(
    trimmedQuery,
    PATH_SUGGESTION_DEBOUNCE_MS,
  );
  const pluginSearchMatchesInput = debouncedQuery === trimmedQuery;
  const pluginSearch = usePluginMentionSearch(
    {
      trigger,
      query: debouncedQuery,
      projectId: projectId ?? null,
      threadId: options.currentThreadId ?? null,
    },
    {
      enabled:
        hasMentionProviders &&
        pluginSearchMatchesInput &&
        debouncedQuery.length > 0,
    },
  );
  const projectNamesById = useMemo(
    () => buildProjectNamesById(projectNamesQuery.data),
    [projectNamesQuery.data],
  );
  const projectCandidates = useMemo(
    () => buildProjectMentionCandidates(projectNamesQuery.data),
    [projectNamesQuery.data],
  );
  const sectionCandidates = useMemo(
    () => buildSectionMentionCandidates(projectNamesQuery.data),
    [projectNamesQuery.data],
  );

  const currentThreadId = options.currentThreadId;
  const resolveTitle = useResolveThreadTitle();
  const pathSuggestions = useMemo(
    () =>
      includeBuiltInSources
        ? buildPathMentionSuggestions({
            paths: pathSearch.suggestions,
          })
        : [],
    [includeBuiltInSources, pathSearch.suggestions],
  );
  const threadSuggestions = useMemo(() => {
    if (!includeBuiltInSources) return [];
    return buildThreadMentionSuggestions({
      threads: threadsQuery.data ?? [],
      query: trimmedQuery,
      currentProjectId: projectId,
      currentThreadId,
      currentEnvironmentId: options.environmentId,
      projectNamesById,
      limit: PROMPT_MENTION_SOURCE_LIMIT,
      resolveTitle,
    });
  }, [
    currentThreadId,
    includeBuiltInSources,
    options.environmentId,
    projectId,
    projectNamesById,
    resolveTitle,
    threadsQuery.data,
    trimmedQuery,
  ]);
  const projectSuggestions = useMemo(() => {
    if (!includeBuiltInSources) return [];
    return buildProjectMentionSuggestions({
      projects: projectCandidates,
      query: trimmedQuery,
      limit: PROMPT_MENTION_SOURCE_LIMIT,
    });
  }, [includeBuiltInSources, projectCandidates, trimmedQuery]);
  const sectionSuggestions = useMemo(() => {
    if (!includeBuiltInSources) return [];
    return buildSectionMentionSuggestions({
      sections: sectionCandidates,
      query: trimmedQuery,
      limit: PROMPT_MENTION_SOURCE_LIMIT,
    });
  }, [sectionCandidates, includeBuiltInSources, trimmedQuery]);
  const mentionProviders = pluginContributions.data?.mentionProviders;
  const pluginSuggestions = useMemo(
    () =>
      hasMentionProviders && pluginSearchMatchesInput
        ? buildPluginMentionSuggestions(
            orderMentionGroups(pluginSearch.data ?? [], mentionProviders ?? []),
          )
        : [],
    [
      hasMentionProviders,
      mentionProviders,
      pluginSearch.data,
      pluginSearchMatchesInput,
    ],
  );
  const results = useMemo(
    () =>
      buildPromptMentionResults({
        query: hasQuery ? trimmedQuery : "",
        paths: hasQuery ? pathSuggestions : [],
        threads: hasQuery ? threadSuggestions : [],
        projects: hasQuery ? projectSuggestions : [],
        sections: hasQuery ? sectionSuggestions : [],
        plugins: hasQuery ? pluginSuggestions : [],
      }),
    [
      hasQuery,
      pathSuggestions,
      threadSuggestions,
      projectSuggestions,
      sectionSuggestions,
      pluginSuggestions,
      trimmedQuery,
    ],
  );

  const isSearching =
    (includeBuiltInSources &&
      (pathSearch.isDebouncing ||
        pathSearch.isLoading ||
        pathSearch.isRefreshing ||
        projectNamesQuery.isLoading ||
        projectNamesQuery.isFetching ||
        threadsQuery.isLoading ||
        threadsQuery.isFetching)) ||
    (hasMentionProviders &&
      (!pluginSearchMatchesInput ||
        pluginSearch.isLoading ||
        pluginSearch.isFetching));
  const isLoading = hasQuery && results.suggestions.length === 0 && isSearching;
  const isRefreshing =
    hasQuery && results.suggestions.length > 0 && isSearching;
  const isError =
    hasQuery &&
    results.suggestions.length === 0 &&
    !isSearching &&
    ((includeBuiltInSources &&
      (pathSearch.isError ||
        threadsQuery.isError ||
        projectNamesQuery.isError)) ||
      (hasMentionProviders && pluginSearch.isError));

  return {
    results,
    isLoading,
    isRefreshing,
    isError,
  };
}
