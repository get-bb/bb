/**
 * Do Code's own: the workspace's skills (`plugins/skills/contract.ts`): each can be read,
 * switched off and removed. Skills are written by the agent or installed, not edited here.
 */
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Switch } from "@astryxdesign/core/Switch";
import { useState } from "react";

import { api, errorMessage, useApiQuery } from "./api";
import {
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import { TaskDialog } from "./settingsDialog";

interface SkillSummary {
  readonly name: string;
  readonly description: string;
  readonly source: "bundled" | "agent" | "installed" | "repository";
  readonly origin: string | null;
  readonly enabled: boolean;
  readonly files: ReadonlyArray<string>;
}

type SkillDetail = SkillSummary & { readonly contents: Readonly<Record<string, string>> };

const SOURCE_LABEL: Record<SkillSummary["source"], string> = {
  bundled: "Comes with Do Code",
  agent: "Written here",
  installed: "Installed from a URL",
  repository: "From a repository",
};

function SkillDialog({ name, onClose }: { readonly name: string; readonly onClose: () => void }) {
  const detail = useApiQuery(`skill:${name}`, (signal) =>
    api.get<SkillDetail>(`/skills/${encodeURIComponent(name)}`, { signal }),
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
      subtitle={detail.data?.description ?? "The text the agent loads when a task calls for it."}
    >
      {detail.error ? <SettingsError>{detail.error.message}</SettingsError> : null}
      {detail.loading && detail.data === undefined ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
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

export function PluginsSkills() {
  const skills = useApiQuery("skills", (signal) =>
    api.get<{ skills: SkillSummary[] }>("/skills", { signal }),
  );
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SkillSummary | null>(null);
  const list = skills.data?.skills ?? [];

  const setEnabled = (skill: SkillSummary, enabled: boolean) => {
    setError(null);
    api.put(`/skills/${encodeURIComponent(skill.name)}/enabled`, { enabled }).then(
      () => skills.reload(),
      (cause: unknown) => setError(errorMessage(cause)),
    );
  };

  return (
    <SettingsSection title="Skills">
      <SettingsError>{error ?? skills.error?.message}</SettingsError>
      {skills.data === undefined ? (
        // A refusal is said above, once.
        skills.error ? null : (
          <SettingsEmptyRow>Loading skills</SettingsEmptyRow>
        )
      ) : list.length === 0 ? (
        <SettingsEmptyRow>
          No skills. The agent writes one when you ask it to remember how to do something.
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
                  <Button
                    size="sm"
                    variant="ghost"
                    label={`Remove ${skill.name}`}
                    onClick={() => setRemoving(skill)}
                  >
                    Remove
                  </Button>
                  <Switch
                    size="sm"
                    label={`${skill.name} on for the workspace's threads`}
                    isLabelHidden
                    value={skill.enabled}
                    onChange={(checked) => setEnabled(skill, checked)}
                  />
                </span>
              }
            />
          ))}
        </SettingsList>
      )}
      {viewing === null ? null : <SkillDialog name={viewing} onClose={() => setViewing(null)} />}
      <ConfirmDialog
        open={removing !== null}
        title={`Remove the skill ${removing?.name ?? ""}?`}
        description={
          removing?.source === "bundled"
            ? "It comes with Do Code. Removing it takes it away from the workspace's threads."
            : "Its text is deleted. The workspace's threads are no longer offered it."
        }
        action="Remove"
        onConfirm={async () => {
          if (removing === null) return;
          await api.delete(`/skills/${encodeURIComponent(removing.name)}`);
          await skills.reload();
        }}
        onClose={() => setRemoving(null)}
      />
    </SettingsSection>
  );
}
