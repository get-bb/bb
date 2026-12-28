import { useCallback, useMemo, useState } from "react";
import {
  keepPreviousData,
  QueryClientProvider,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type { SkillSummary } from "@bb/server-contract";
import {
  ResourceCollectionPage,
  ResourceListState,
  TOOLS_PAGE_BAND_CLASSES,
} from "@bb/shared-ui/resource-list";
import { CREATE_SKILL_PROMPT } from "@bb/client-core";
import { Composer } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
import { SkillsView } from "bb-plugin-bb--skills/contract";
import { CreateSkillButton } from "bb-plugin-bb--skills/create-skill";
import { buildSkillEditThreadPrompt } from "bb-plugin-bb--skills/edit-prompt";
import {
  RegistrySkillDetailView,
  RegistrySkillsBrowsePage,
} from "./SkillsBrowse";
import {
  marketplaceQueryClient,
  projectSkillsOptions,
  registryEntryOptions,
} from "./queries";
import {
  buildRegistrySkillReferencePrompt,
  fetchRegistrySkillDetail,
  fetchRegistrySkillEntries,
  fetchRegistryRepositoryStars,
  fetchRegistrySkills,
  REGISTRY_PAGE_SIZE,
  registryRepositoryKey,
  resolveInstalledRegistrySkill,
  type RegistryRanking,
  type RegistrySkill,
} from "./skills-registry";

const EMPTY_SKILLS: readonly SkillSummary[] = [];
const REGISTRY_LIST_STALE_TIME_MS = 30 * 60_000;
const DESCRIPTION = (
  <>
    Trending agent skills from{" "}
    <a
      href="https://skills.sh"
      target="_blank"
      rel="noreferrer"
      className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      skills.sh
    </a>
    . Install one and every agent you use in bb can run it.
  </>
);

interface MarketplaceProps {
  registrySkillId: string | null;
}

export function MarketplacePage({ registrySkillId }: MarketplaceProps) {
  const skillCalls = useService(Skills);
  const registry = skillCalls.registry;
  const queryClient = useQueryClient();
  const composer = useService(Composer);
  const skillsView = useService(SkillsView);
  const [registrySearch, setRegistrySearch] = useState("");
  const [registryPage, setRegistryPage] = useState(0);
  const skills =
    useQuery({
      ...projectSkillsOptions(skillCalls, PERSONAL_PROJECT_ID),
      staleTime: 0,
      refetchOnMount: "always",
    }).data?.skills ?? EMPTY_SKILLS;
  const browsing = registrySkillId === null;
  const registryQuery = useQuery({
    queryKey: ["skills-registry", registrySearch.trim(), registryPage],
    queryFn: ({ signal }) =>
      fetchRegistrySkills(registry, {
        query: registrySearch,
        page: registryPage,
        perPage: REGISTRY_PAGE_SIZE,
        signal,
      }),
    enabled: browsing,
    refetchOnWindowFocus: false,
    staleTime: REGISTRY_LIST_STALE_TIME_MS,
  });
  const trimmedRegistrySearch = registrySearch.trim();
  const [loadedRegistry, setLoadedRegistry] = useState<{
    ranking: RegistryRanking;
    search: string;
    skills: RegistrySkill[];
    hasMore: boolean;
  }>({
    ranking: "trending",
    search: trimmedRegistrySearch,
    skills: [],
    hasMore: false,
  });
  const registryData = registryQuery.data;
  const [mergedRegistryInputs, setMergedRegistryInputs] = useState<{
    data: typeof registryData;
    search: string;
  }>({ data: undefined, search: trimmedRegistrySearch });
  if (
    mergedRegistryInputs.data !== registryData ||
    mergedRegistryInputs.search !== trimmedRegistrySearch
  ) {
    setMergedRegistryInputs({
      data: registryData,
      search: trimmedRegistrySearch,
    });
    if (registryData !== undefined) {
      setLoadedRegistry((current) => {
        const matches =
          current.ranking === registryData.ranking &&
          current.search === trimmedRegistrySearch;
        const base = matches ? current.skills : [];
        const seen = new Set(base.map((skill) => skill.id));
        const fresh = registryData.skills.filter(
          (skill) => !seen.has(skill.id),
        );
        return {
          ranking: registryData.ranking,
          search: trimmedRegistrySearch,
          skills: fresh.length === 0 && matches ? base : [...base, ...fresh],
          hasMore: registryData.pagination.hasMore,
        };
      });
    }
  }
  const loadedRegistrySkills = useMemo(
    () =>
      loadedRegistry.search === trimmedRegistrySearch
        ? loadedRegistry.skills
        : [],
    [loadedRegistry, trimmedRegistrySearch],
  );
  const registryRepositorySources = useMemo(() => {
    const sources = new Map<string, string>();
    for (const skill of loadedRegistrySkills) {
      if (skill.stars === null) {
        const repositoryKey = registryRepositoryKey(skill.source);
        if (!sources.has(repositoryKey)) {
          sources.set(repositoryKey, skill.source);
        }
      }
    }
    return [...sources.entries()].map(([repositoryKey, source]) => ({
      repositoryKey,
      source,
    }));
  }, [loadedRegistrySkills]);
  const registryRepositoryStars = useQueries({
    queries: registryRepositorySources.map(({ repositoryKey, source }) => ({
      queryKey: ["skills-registry-repository-stars", repositoryKey],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchRegistryRepositoryStars(registry, source, signal),
      enabled: browsing,
      staleTime: 6 * 60 * 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
    combine: (results) => ({
      values: new Map(
        registryRepositorySources.flatMap(({ repositoryKey }, index) => {
          const value = results[index]?.data;
          return value === undefined ? [] : ([[repositoryKey, value]] as const);
        }),
      ),
      pendingRepositoryKeys: new Set(
        registryRepositorySources.flatMap(({ repositoryKey }, index) =>
          results[index]?.isPending ? [repositoryKey] : [],
        ),
      ),
    }),
  });
  const registryRanking = loadedRegistry.ranking;
  const registryDescriptionSkillIds = useMemo(
    () =>
      loadedRegistrySkills
        .filter(
          (skill) => skill.summary === null || registryRanking === "trending",
        )
        .map((skill) => skill.id)
        .sort(),
    [loadedRegistrySkills, registryRanking],
  );
  const registryEntriesQuery = useQuery({
    queryKey: ["skills-registry-entries", registryDescriptionSkillIds],
    queryFn: ({ signal }) =>
      fetchRegistrySkillEntries(registry, registryDescriptionSkillIds, signal),
    enabled: browsing && registryDescriptionSkillIds.length > 0,
    staleTime: 30 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });
  const registryDescriptions = useMemo(() => {
    const values = new Map(
      (registryEntriesQuery.data ?? []).map(
        (entry) => [entry.id, entry] as const,
      ),
    );
    return {
      values,
      pendingSkillIds: new Set(
        registryEntriesQuery.isFetching
          ? registryDescriptionSkillIds.filter((id) => !values.has(id))
          : [],
      ),
    };
  }, [
    registryEntriesQuery.data,
    registryEntriesQuery.isFetching,
    registryDescriptionSkillIds,
  ]);
  const registrySkills = useMemo(
    () =>
      loadedRegistrySkills.map((skill) => {
        const entry = registryDescriptions.values.get(skill.id);
        const describedSkill =
          entry === undefined
            ? skill
            : {
                ...skill,
                ...(registryRanking === "trending"
                  ? { installs: entry.installs }
                  : {}),
                topic: entry.topic,
                summary: entry.summary,
              };
        if (describedSkill.stars !== null) return describedSkill;
        const stars = registryRepositoryStars.values.get(
          registryRepositoryKey(describedSkill.source),
        );
        return stars === undefined
          ? describedSkill
          : { ...describedSkill, stars };
      }),
    [
      loadedRegistrySkills,
      registryDescriptions.values,
      registryRepositoryStars.values,
      registryRanking,
    ],
  );
  const unknownInstallSkillIds = useMemo(
    () =>
      new Set(
        registryRanking === "trending"
          ? loadedRegistrySkills.flatMap((skill) =>
              registryDescriptions.values.has(skill.id) ? [] : [skill.id],
            )
          : [],
      ),
    [registryRanking, loadedRegistrySkills, registryDescriptions.values],
  );
  const pendingRegistrySkillIds = useMemo(
    () =>
      new Set(
        loadedRegistrySkills.flatMap((skill) =>
          registryDescriptions.pendingSkillIds.has(skill.id) ||
          registryRepositoryStars.pendingRepositoryKeys.has(
            registryRepositoryKey(skill.source),
          )
            ? [skill.id]
            : [],
        ),
      ),
    [
      registryDescriptions.pendingSkillIds,
      loadedRegistrySkills,
      registryRepositoryStars.pendingRepositoryKeys,
    ],
  );
  const registrySkillOnPage = useMemo(() => {
    if (registrySkillId === null) {
      return null;
    }
    return (
      registrySkills.find(
        (skill) =>
          skill.id === registrySkillId || skill.skillId === registrySkillId,
      ) ?? null
    );
  }, [registrySkills, registrySkillId]);
  const registryEntryQuery = useQuery({
    ...registryEntryOptions(skillCalls, registrySkillId),
    enabled: !browsing && registrySkillOnPage === null,
  });
  const selectedRegistrySkill =
    registrySkillOnPage ?? registryEntryQuery.data ?? null;
  const registryDetailQuery = useQuery({
    queryKey: ["skills-registry-detail", selectedRegistrySkill?.id ?? "none"],
    queryFn: ({ signal }) =>
      fetchRegistrySkillDetail(registry, {
        source: selectedRegistrySkill!.source,
        skillId: selectedRegistrySkill!.skillId,
        signal,
      }),
    enabled: selectedRegistrySkill !== null,
    staleTime: 5 * 60_000,
  });
  const findLocalRegistrySkill = useCallback(
    (skill: RegistrySkill): SkillSummary | null =>
      resolveInstalledRegistrySkill(skill, skills),
    [skills],
  );
  const startThread = useCallback(
    (prompt: string | ReturnType<typeof buildSkillEditThreadPrompt>) =>
      composer.open({
        focusPrompt: true,
        initialPrompt: prompt,
        replacePrompt: true,
      }),
    [composer],
  );
  const openRegistrySkill = useCallback(
    (skill: RegistrySkill) => {
      const localSkill = findLocalRegistrySkill(skill);
      if (localSkill !== null) {
        skillsView.openSkill(localSkill.id);
        return;
      }
      queryClient.setQueryData(
        registryEntryOptions(skillCalls, skill.id).queryKey,
        skill,
      );
      skillsView.openRegistrySkill(skill.id);
    },
    [findLocalRegistrySkill, queryClient, skillCalls, skillsView],
  );
  const changeSearch = useCallback((nextQuery: string) => {
    setRegistrySearch(nextQuery);
    setRegistryPage(0);
  }, []);
  const forkRegistrySkill = useCallback(
    (skill: RegistrySkill) =>
      startThread(buildRegistrySkillReferencePrompt(skill)),
    [startThread],
  );
  const registryDetail = registryDetailQuery.data ?? null;
  if (!browsing && selectedRegistrySkill === null)
    return (
      <ResourceListState
        state={registryEntryQuery.isError ? "error" : "loading"}
        message={
          registryEntryQuery.isError
            ? "This registry skill could not be loaded."
            : "Loading registry skill"
        }
        layout="detail"
        onRetry={() => void registryEntryQuery.refetch()}
      />
    );
  if (selectedRegistrySkill !== null) {
    if (registryDetailQuery.isLoading)
      return (
        <ResourceListState
          state="loading"
          message="Checking skill source"
          layout="detail"
        />
      );
    if (registryDetailQuery.isError || registryDetail === null)
      return (
        <ResourceListState
          state="error"
          message="This registry skill is no longer available from its source."
          layout="detail"
          onRetry={() => void registryDetailQuery.refetch()}
        />
      );
    const localSkill = findLocalRegistrySkill(selectedRegistrySkill);
    return (
      <RegistrySkillDetailView
        skill={selectedRegistrySkill}
        detail={registryDetail}
        localSkill={localSkill}
        localPath={localSkill?.filePath ?? null}
        onRetry={() => void registryDetailQuery.refetch()}
        onFork={forkRegistrySkill}
        onEditLocalSkill={(skill) =>
          startThread(buildSkillEditThreadPrompt(skill))
        }
      />
    );
  }
  return (
    <ResourceCollectionPage
      id="skills-marketplace"
      description={DESCRIPTION}
      bandClassName={TOOLS_PAGE_BAND_CLASSES}
    >
      <RegistrySkillsBrowsePage
        skills={registrySkills}
        action={
          <CreateSkillButton
            onCreate={(prompt) => startThread(prompt ?? CREATE_SKILL_PROMPT)}
          />
        }
        pendingSkillIds={pendingRegistrySkillIds}
        unknownInstallSkillIds={unknownInstallSkillIds}
        isLoading={
          registryQuery.isFetching && loadedRegistrySkills.length === 0
        }
        loadingMore={
          registryQuery.isFetching && loadedRegistrySkills.length > 0
        }
        hasMore={
          loadedRegistry.search === trimmedRegistrySearch &&
          loadedRegistry.hasMore
        }
        hasError={registryQuery.isError}
        query={registrySearch}
        onRetry={() => void registryQuery.refetch()}
        onQueryChange={changeSearch}
        onLoadMore={() => {
          if (!registryQuery.isFetching)
            setRegistryPage((current) => current + 1);
        }}
        onFork={forkRegistrySkill}
        onSelect={openRegistrySkill}
      />
    </ResourceCollectionPage>
  );
}

export default function Marketplace(props: MarketplaceProps) {
  return (
    <QueryClientProvider client={marketplaceQueryClient(useService(Skills))}>
      <MarketplacePage {...props} />
    </QueryClientProvider>
  );
}
