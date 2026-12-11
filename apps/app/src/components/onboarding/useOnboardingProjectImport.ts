import { useEffect, useRef, useState } from "react";
import { isPromptDraftEmpty } from "@bb/client-core";
import { useCreateProject } from "@/hooks/mutations/project-mutations";
import { usePromptDraftController } from "@/hooks/usePromptDraftStorage";
import { useImportedProjectDefault } from "@/lib/root-compose-selection";
import {
  recordTelemetryEvent,
  type OnboardingEntry,
} from "./onboarding-telemetry";
import { operationFailureReason } from "./operation-failure-reason";

interface ProjectImportLifetime {
  active: boolean;
  canSelect: boolean;
}

async function runProjectImport({
  lifetime,
  entry,
  hostId,
  repos,
  createProject,
  setImportedProjectDefault,
  setImporting,
  onSettled,
  onContinue,
}: {
  lifetime: ProjectImportLifetime;
  entry: OnboardingEntry;
  hostId: string;
  repos: readonly { name: string; path: string }[];
  createProject: ReturnType<typeof useCreateProject>["mutateAsync"];
  setImportedProjectDefault: (projectId: string) => void;
  setImporting: (importing: boolean) => void;
  onSettled: () => void;
  onContinue: () => void;
}): Promise<void> {
  setImporting(true);
  let lastImportedProjectId: string | null = null;
  let succeededCount = 0;
  const recordOutcome = (
    outcome: "started" | "succeeded" | "failed",
    error?: unknown,
  ) =>
    recordTelemetryEvent({
      name: "onboarding_operation",
      properties: {
        entry,
        step: "projects",
        operation: "import",
        outcome,
        item_count: repos.length,
        succeeded_count: succeededCount,
        ...(outcome === "failed"
          ? { failure_reason: operationFailureReason(error) }
          : {}),
      },
    });
  recordOutcome("started");
  try {
    for (const repo of repos) {
      if (!lifetime.active) return;
      const project = await createProject({
        name: repo.name,
        source: { type: "local_path", hostId, path: repo.path },
      });
      lastImportedProjectId = project.id;
      succeededCount += 1;
    }
    recordOutcome("succeeded");
  } catch (error) {
    recordOutcome("failed", error);
    return;
  } finally {
    if (lifetime.active) {
      if (lifetime.canSelect && lastImportedProjectId !== null) {
        setImportedProjectDefault(lastImportedProjectId);
      }
      setImporting(false);
      onSettled();
    }
  }
  if (lifetime.active) onContinue();
}

export function useOnboardingProjectImport({
  entry,
  onContinue,
  onSettled,
}: {
  entry: OnboardingEntry;
  onContinue: () => void;
  onSettled: () => void;
}) {
  const createProject = useCreateProject();
  const setImportedProjectDefault = useImportedProjectDefault();
  const draft = usePromptDraftController({ kind: "new-thread" });
  const lifetimeRef = useRef<ProjectImportLifetime | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    const lifetime = {
      active: true,
      canSelect:
        entry === "first_run" && isPromptDraftEmpty(draft.getCurrent()),
    };
    lifetimeRef.current = lifetime;
    const checkDraft = () => {
      if (!isPromptDraftEmpty(draft.getCurrent())) lifetime.canSelect = false;
    };
    checkDraft();
    const unsubscribe = draft.subscribe(checkDraft);
    return () => {
      lifetime.active = false;
      unsubscribe();
    };
  }, [draft, entry]);

  const importProjects = async (
    hostId: string,
    repos: readonly { name: string; path: string }[],
  ) => {
    const lifetime = lifetimeRef.current;
    if (importing || !lifetime?.active) return;
    await runProjectImport({
      lifetime,
      entry,
      hostId,
      repos,
      createProject: createProject.mutateAsync,
      setImportedProjectDefault,
      setImporting,
      onSettled,
      onContinue,
    });
  };

  return { importing, importProjects };
}
