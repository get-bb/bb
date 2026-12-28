import { useCallback, useMemo, useState } from "react";
import { MY_SKILLS, PANEL_PATH } from "./routes";
import { SkillFile } from "./skill-file";
import { useQueryClient } from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type { SkillSummary } from "@bb/server-contract";
import { ResourceListState } from "@bb/shared-ui/resource-list";
import {
  SkillDetailDialogView,
  SkillsOverview,
  type ProviderRoster,
} from "./SkillsCollection";
import { isSkillEditable } from "./skill-taxonomy";
import { CREATE_SKILL_PROMPT } from "@bb/client-core";
import {
  getAbsoluteDirname,
  buildAbsoluteFilePath,
} from "@bb/shared-ui/lib/absolute-file-path";

import {
  prefetchSkillDetail,
  useDeleteSkill,
  useProjectSkills,
  useSkillContent,
  useSkillFiles,
} from "./skills-queries";
import { buildSkillEditThreadPrompt } from "./edit-prompt";

import { Composer, Navigate, Providers } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
const EMPTY_PROVIDERS: readonly never[] = [];
const EMPTY_SKILLS: readonly SkillSummary[] = [];

function useProviderRoster(): ProviderRoster {
  const providers =
    useObserve(useService(Providers).observe()).data ?? EMPTY_PROVIDERS;
  return useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );
}

function SkillDetailPage({
  projectId,
  skill,
  onClose,
  onEdit,
}: {
  projectId: string;
  skill: SkillSummary;
  onClose: () => void;
  onEdit: (skill: SkillSummary) => void;
}) {
  const providerRoster = useProviderRoster();
  const [selectedPath, setSelectedPath] = useState("SKILL.md");
  const skillId = skill.id;
  const [selectedPathSkillId, setSelectedPathSkillId] = useState(skillId);
  if (selectedPathSkillId !== skillId) {
    setSelectedPathSkillId(skillId);
    setSelectedPath("SKILL.md");
  }
  const filesQuery = useSkillFiles(projectId, skill);
  const contentQuery = useSkillContent(projectId, skill, selectedPath);
  const deleteSkill = useDeleteSkill(projectId);

  const canEdit = isSkillEditable(skill);
  const canDelete = canEdit && skill.manageable;
  const rootPath = getAbsoluteDirname({ path: skill.filePath });
  return (
    <SkillFile path={skill.filePath}>
      {({ hostId, canOpen, open }) => (
        <SkillDetailDialogView
          skill={skill}
          providerRoster={providerRoster}
          files={filesQuery.data?.files ?? ["SKILL.md"]}
          selectedPath={selectedPath}
          onSelectPath={setSelectedPath}
          content={contentQuery.data?.content ?? ""}
          isLoadingContent={contentQuery.isLoading}
          isContentError={contentQuery.isError}
          canEdit={canEdit}
          canDelete={canDelete}
          canOpenInEditor={canEdit && canOpen}
          isDeleting={deleteSkill.isPending}
          markdownDocument={
            hostId
              ? {
                  threadId: null,
                  rootPath,
                  target: {
                    kind: "host",
                    hostId,
                    path: buildAbsoluteFilePath({
                      rootPath,
                      path: selectedPath,
                    }),
                  },
                }
              : undefined
          }
          onEdit={() => onEdit(skill)}
          onRetry={() => {
            void filesQuery.refetch();
            void contentQuery.refetch();
          }}
          onDelete={() => {
            if (!canDelete) return;
            deleteSkill.mutate(
              { skillId: skill.id, environmentId: null },
              { onSuccess: onClose },
            );
          }}
          onOpenInEditor={open}
        />
      )}
    </SkillFile>
  );
}

export function SkillsLibrary({ skillId }: { skillId?: string }) {
  const skillCalls = useService(Skills);
  const providerRoster = useProviderRoster();
  const queryClient = useQueryClient();
  const navigation = useService(Navigate);
  const composer = useService(Composer);
  const editSkill = useCallback(
    (skill: SkillSummary) =>
      composer.open({
        focusPrompt: true,
        initialPrompt: buildSkillEditThreadPrompt(skill),
        replacePrompt: true,
      }),
    [composer],
  );
  const [libraryQuery, setLibraryQuery] = useState("");
  const skillsQuery = useProjectSkills(PERSONAL_PROJECT_ID);
  const skills = skillsQuery.data?.skills ?? EMPTY_SKILLS;
  const hasError = skillsQuery.isError && skillsQuery.data === undefined;
  const isLoading =
    skillsQuery.isFetching && skillsQuery.data === undefined && !hasError;
  const selectedSkill = useMemo(() => {
    if (skillId === undefined) return null;
    return skills.find((skill) => skill.id === skillId) ?? null;
  }, [skillId, skills]);
  const openSkill = useCallback(
    (skill: SkillSummary) => {
      navigation.toPluginPanel(PANEL_PATH, { subPath: `skill/${skill.id}` });
    },
    [navigation],
  );
  const closeSkillDetail = useCallback(() => {
    navigation.toPluginPanel(PANEL_PATH, { subPath: MY_SKILLS });
  }, [navigation]);
  const handleCreateSkill = useCallback(
    (prompt?: string) => {
      composer.open({
        focusPrompt: true,
        initialPrompt: prompt ?? CREATE_SKILL_PROMPT,
        replacePrompt: true,
      });
    },
    [composer],
  );
  return (
    <>
      {skillId !== undefined && hasError ? (
        <ResourceListState
          state="error"
          message="Couldn't load skill."
          layout="detail"
          onRetry={() => void skillsQuery.refetch()}
        />
      ) : skillId !== undefined && isLoading ? (
        <ResourceListState
          state="loading"
          message="Loading skill"
          layout="detail"
        />
      ) : skillId !== undefined && selectedSkill === null ? (
        <ResourceListState
          state="empty"
          message="Skill not found."
          layout="detail"
        />
      ) : selectedSkill ? (
        <SkillDetailPage
          projectId={PERSONAL_PROJECT_ID}
          skill={selectedSkill}
          onClose={closeSkillDetail}
          onEdit={editSkill}
        />
      ) : (
        <SkillsOverview
          skills={skills}
          providerRoster={providerRoster}
          isLoading={isLoading}
          hasError={hasError}
          query={libraryQuery}
          onCreateSkill={handleCreateSkill}
          onSelectSkill={openSkill}
          onPrefetchSkill={(skill) =>
            prefetchSkillDetail(
              skillCalls,
              queryClient,
              PERSONAL_PROJECT_ID,
              skill,
            )
          }
          onQueryChange={setLibraryQuery}
          onRetry={() => void skillsQuery.refetch()}
        />
      )}
    </>
  );
}
