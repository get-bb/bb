/**
 * Do Code's own: the dialogs of the People page. One that asks before something that cannot
 * be taken back (remove, leave, withdraw, delete, hand over), and one that makes a team.
 */
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useState, type ReactNode } from "react";

import { api, errorMessage } from "./api";
import { ConfirmDialogFrame } from "./PluginsConfirmDialog";
import { TaskDialog } from "./settingsDialog";
import type { WorkspaceSummary } from "./workspaces";

/** What is asked before it is done. `run` does it; a refusal is shown in the dialog. */
export interface PeopleConfirmation {
  readonly title: string;
  readonly description: ReactNode;
  /** The button that goes ahead, such as "Remove". */
  readonly confirm: string;
  readonly destructive?: boolean;
  readonly run: () => Promise<void>;
}

export function PeopleConfirmDialog({
  confirmation,
  onClose,
}: {
  readonly confirmation: PeopleConfirmation | null;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The words stay while the dialog closes, so it does not empty as it fades.
  const [shown, setShown] = useState<PeopleConfirmation | null>(confirmation);
  useEffect(() => {
    if (confirmation !== null) {
      setShown(confirmation);
      setError(null);
    }
  }, [confirmation]);

  const goAhead = async () => {
    if (confirmation === null) return;
    setBusy(true);
    setError(null);
    try {
      await confirmation.run();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <ConfirmDialogFrame
      open={confirmation !== null}
      title={shown?.title ?? ""}
      description={shown?.description}
      action={shown?.confirm ?? ""}
      tone={shown?.destructive === false ? "default" : "destructive"}
      busy={busy}
      error={error}
      onAction={() => void goAhead()}
      onClose={onClose}
    />
  );
}

/** Asks for a name and makes the team; `onCreated` gets the team the server made. */
export function PeopleCreateTeamDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (team: WorkspaceSummary) => Promise<void> | void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);

  const submit = async () => {
    if (name.trim() === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const team = await api.post<WorkspaceSummary>("/workspaces", { name: name.trim() });
      await onCreated(team);
      onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <TaskDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title="Create a team"
      subtitle="A team is a workspace you share. Everyone in it can read and write in its threads, except the ones marked private."
      onSubmit={() => void submit()}
      footer={
        <>
          <Button
            variant="ghost"
            label="Cancel"
            isDisabled={busy}
            onClick={() => onOpenChange(false)}
          />
          <Button
            type="submit"
            variant="primary"
            label="Create team"
            isLoading={busy}
            isDisabled={name.trim() === ""}
          />
        </>
      }
    >
      <TextInput
        label="Team name"
        hasAutoFocus
        placeholder="Acme"
        value={name}
        onChange={(value) => setName(value.slice(0, 60))}
      />
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </TaskDialog>
  );
}
