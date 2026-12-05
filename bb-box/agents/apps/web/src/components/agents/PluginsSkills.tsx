/**
 * Agents' own: skills (`plugins/skills/contract.ts`), the workspace's or the person's own
 * (`scope: "person"`): each can be read, switched off and removed. Skills are written by the
 * agent or installed, not edited here. Only the owner changes the workspace's; a person's own
 * are hers.
 */
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Switch } from "@astryxdesign/core/Switch";
import { useState } from "react";

import { api, errorMessage, useApiQuery, type ApiQuery } from "./api";
import {
  DisabledReason,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsSection,
} from "./AgentsSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import { TaskDialog } from "./settingsDialog";
import type { AgentsMe } from "./me";

type Whose = "workspace" | "person";

interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly source: "bundled" | "agent" | "installed" | "repository";
  readonly origin: string | null;
  readonly enabled: boolean;
  readonly files: ReadonlyArray<string>;
}

type SkillDetail = SkillSummary & {
  readonly contents: Readonly<Record<string, string>>;
};

const SOURCE_LABEL: Record<SkillSummary["source"], string> = {
  bundled: "Comes with Agents",
  agent: "Written here",
  installed: "Installed from a URL",
  repository: "From a repository",
};

/** What a call says of whose skills it means: nothing for the workspace's, the default. */
const whose = (scope: Whose): ApiQuery => (scope === "person" ? { scope } : {});

function SkillDialog({
  scope,
  name,
  onClose,
}: {
  readonly scope: Whose;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const detail = useApiQuery(`skill:${scope}:${name}`, (signal) =>
    api.get<SkillDetail>(`/skills/${encodeURIComponent(name)}`, {
      query: whose(scope),
      signal,
    }),
  );
  // SKILL.md first: it is the skill; the rest are what it refers to.
  const files = Object.entries(detail.data?.contents ?? {}).sort(([a], [b]) =>
    a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b),
  );
  return (
    <TaskDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      width={672}
      purpose="info"
      title={name}
      subtitle={
        detail.data?.description ??
        "The text the agent loads when a task calls for it."
      }
    >
      {detail.error ? (
        <SettingsError>{detail.error.message}</SettingsError>
      ) : null}
      {detail.loading && detail.data === undefined ? (
        <p className="flex items-center gap-2 text-(length:--text-body-size) text-muted-foreground">
          <Spinner size="sm" /> Loading
        </p>
      ) : null}
      {files.map(([path, text]) => (
        <div key={path} className="grid gap-1.5">
          <p className="font-mono text-xs text-muted-foreground">{path}</p>
          <pre
            data-skill-file={path}
            className="max-h-96 overflow-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground"
          >
            {text}
          </pre>
        </div>
      ))}
    </TaskDialog>
  );
}

export function PluginsSkills({
  state,
  scope,
}: {
  readonly state: AgentsMe;
  readonly scope: Whose;
}) {
  const skills = useApiQuery(`skills:${scope}`, (signal) =>
    api.get<{ skills: SkillSummary[] }>("/skills", {
      query: whose(scope),
      signal,
    }),
  );
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SkillSummary | null>(null);
  // A person's own list repeats what comes with Agents, which is everyone's: listed once, above.
  const list = (skills.data?.skills ?? []).filter(
    (skill) => scope === "workspace" || skill.source !== "bundled",
  );
  // The workspace's skills are the owner's to change; a person's own are hers.
  const reason = scope === "workspace" ? state.ownerOnlyReason : null;
  const label = (skill: SkillSummary) =>
    scope === "workspace"
      ? `${skill.name} on for the workspace's threads`
      : `${skill.name} on for your threads`;

  const setEnabled = (skill: SkillSummary, enabled: boolean) => {
    setError(null);
    api
      .put(`/skills/${encodeURIComponent(skill.name)}/enabled`, {
        ...whose(scope),
        enabled,
      })
      .then(
        () => skills.reload(),
        (cause: unknown) => setError(errorMessage(cause)),
      );
  };

  return (
    <SettingsSection title={scope === "workspace" ? "Skills" : "Your skills"}>
      <SettingsError>{error ?? skills.error?.message}</SettingsError>
      {skills.data === undefined ? (
        // A refusal is said above, once.
        skills.error ? null : (
          <SettingsEmptyRow>Loading skills</SettingsEmptyRow>
        )
      ) : list.length === 0 ? (
        <SettingsEmptyRow>
          {scope === "workspace"
            ? "No skills for everyone."
            : "None yet. The agent keeps one for you when you ask it to remember how to do something."}
        </SettingsEmptyRow>
      ) : (
        <SettingsList>
          {list.map((skill) => (
            <ListItem
              key={skill.name}
              data-skill={skill.name}
              label={skill.name}
              description={
                <span className="flex flex-col gap-0.5">
                  <span className="line-clamp-2">{skill.description}</span>
                  <span className="truncate">
                    {SOURCE_LABEL[skill.source] ?? skill.source}
                    {skill.origin ? `: ${skill.origin}` : ""}
                  </span>
                </span>
              }
              endContent={
                <span className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    label={`View ${skill.name}`}
                    onClick={() => setViewing(skill.name)}
                  >
                    View
                  </Button>
                  <DisabledReason reason={reason}>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`Remove ${skill.name}`}
                      isDisabled={reason !== null}
                      onClick={() => setRemoving(skill)}
                    >
                      Remove
                    </Button>
                  </DisabledReason>
                  <DisabledReason reason={reason}>
                    <Switch
                      size="sm"
                      label={label(skill)}
                      isLabelHidden
                      value={skill.enabled}
                      isDisabled={reason !== null}
                      onChange={(checked) => setEnabled(skill, checked)}
                    />
                  </DisabledReason>
                </span>
              }
            />
          ))}
        </SettingsList>
      )}
      {viewing === null ? null : (
        <SkillDialog
          scope={scope}
          name={viewing}
          onClose={() => setViewing(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={`Remove the skill ${removing?.name ?? ""}?`}
        description={
          scope === "person"
            ? "Its text is deleted. Your threads are no longer offered it."
            : removing?.source === "bundled"
              ? "It comes with Agents. Removing it takes it away from the workspace's threads."
              : "Its text is deleted. The workspace's threads are no longer offered it."
        }
        action="Remove"
        onConfirm={async () => {
          if (removing === null) return;
          await api.delete(`/skills/${encodeURIComponent(removing.name)}`, {
            query: whose(scope),
          });
          await skills.reload();
        }}
        onClose={() => setRemoving(null)}
      />
    </SettingsSection>
  );
}
