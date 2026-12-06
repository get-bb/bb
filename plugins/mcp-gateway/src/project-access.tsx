import { useCallback, useEffect, useState } from "react";
import {
  experimental_Icon as Icon,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { overrideLabel } from "./access-text.js";
import type { ProjectName } from "./access-text.js";
import { Avatar } from "./avatar.js";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type ProjectAccess = StandardSchemaV1InferOutput<
  Contract["access.project"]["output"]
>;
type Entry = ProjectAccess["connections"][number];

const CHOICES = ["default", "on", "off"] as const;
type ChoiceValue = (typeof CHOICES)[number];

function isChoice(value: string): value is ChoiceValue {
  return CHOICES.some((choice) => choice === value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ProjectSwitch({
  entry,
  projectName,
  busy,
  onChange,
}: {
  entry: Entry;
  projectName: string;
  busy: boolean;
  onChange(override: "on" | "off" | null): void;
}) {
  return (
    <Select
      value={entry.override ?? "default"}
      disabled={busy}
      onValueChange={(next) => {
        if (isChoice(next)) onChange(next === "default" ? null : next);
      }}
    >
      <SelectTrigger
        aria-label={`${entry.name} in ${projectName}`}
        className="h-8 w-36"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="default">
          {overrideLabel(null, entry.enabled)}
        </SelectItem>
        <SelectItem value="on">On</SelectItem>
        <SelectItem value="off">Off</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function ProjectAccessView({
  projects,
  initialProjectId,
  onBack,
  onAddForProject,
}: {
  projects: readonly ProjectName[];
  initialProjectId: string | null;
  onBack(): void;
  onAddForProject(projectId: string): void;
}) {
  const rpc = useRpc<Contract>();
  const [projectId, setProjectId] = useState<string | null>(
    initialProjectId ?? projects[0]?.id ?? null,
  );
  const [loaded, setLoaded] = useState<ProjectAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(
    (wanted: string): void => {
      rpc
        .call("access.project", { projectId: wanted })
        .then((access) => {
          setLoaded(access);
          setError(null);
        })
        .catch((loadError: unknown) => setError(errorMessage(loadError)));
    },
    [rpc],
  );

  useEffect(() => {
    if (projectId !== null) load(projectId);
  }, [load, projectId]);

  useRealtime("access", () => {
    if (projectId !== null) load(projectId);
  });

  const set = async (
    entry: Entry,
    override: "on" | "off" | null,
  ): Promise<void> => {
    if (projectId === null) return;
    setBusy(entry.id);
    setError(null);
    setLoaded((current) =>
      current === null
        ? null
        : {
            ...current,
            connections: current.connections.map((candidate) =>
              candidate.id === entry.id
                ? { ...candidate, override }
                : candidate,
            ),
          },
    );
    try {
      await rpc.call("access.setProject", {
        projectId,
        connection: entry.id,
        override,
      });
    } catch (setError_) {
      setError(errorMessage(setError_));
    } finally {
      setBusy(null);
      load(projectId);
    }
  };

  const project =
    projects.find((candidate) => candidate.id === projectId) ?? null;
  const shown =
    loaded !== null && loaded.project.id === projectId
      ? loaded.connections
      : null;
  const own = shown?.filter((entry) => entry.homeProjectId !== null) ?? [];
  const shared = shown?.filter((entry) => entry.homeProjectId === null) ?? [];
  const row = (entry: Entry) => (
    <SettingsListItem
      key={entry.id}
      leading={<Avatar name={entry.name} />}
      title={entry.name}
      description={
        entry.homeProjectId === null ? undefined : "This project only"
      }
      control={
        <ProjectSwitch
          entry={entry}
          projectName={project?.name ?? ""}
          busy={busy === entry.id}
          onChange={(override) => void set(entry, override)}
        />
      }
    />
  );

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={onBack}
        >
          <Icon name="ArrowLeft" className="size-3.5" />
          Connections
        </Button>
      </div>
      {projects.length === 0 || projectId === null ? (
        <SettingsList label="Projects">
          <SettingsListMessage>No projects yet.</SettingsListMessage>
        </SettingsList>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold text-foreground">
                MCP in {project?.name ?? "this project"}
              </h3>
              <p className="text-sm text-muted-foreground">
                Which connections agents can use in this project. A thread can
                still switch one off for itself.
              </p>
            </div>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger aria-label="Project" className="h-8 w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <SettingsList label={`Connections in ${project?.name ?? ""}`}>
            {shown === null ? (
              <SettingsListMessage>
                {error ?? "Loading the connections…"}
              </SettingsListMessage>
            ) : shown.length === 0 ? (
              <SettingsListMessage>No connections yet.</SettingsListMessage>
            ) : (
              [...shared, ...own].map(row)
            )}
          </SettingsList>
          {shown !== null && error !== null ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div>
            <button
              type="button"
              className="text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
              onClick={() => onAddForProject(projectId)}
            >
              Add a connection for this project only
            </button>
          </div>
        </>
      )}
    </div>
  );
}
