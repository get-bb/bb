/**
 * Do Code's own: the machines of a workspace. What each is (its connector and traits, said in
 * words), whether it is up, who added it; adding one from the kinds the deployment lets a
 * workspace add, and deleting one. Anyone in the workspace may add; whoever added a machine, or
 * an admin, deletes. An admin also chooses what a thread's own sandbox is made from.
 */
import { PlusIcon } from "~/lib/icons";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useState } from "react";

import { errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./DoCodeSettingsPage";
import {
  Mark,
  MachinesConfirm,
  MachinesList,
  MachinesListRow,
  MachinesStatus,
} from "./MachinesConfirm";
import {
  addableKinds,
  addedOn,
  capabilitiesInWords,
  chosenSandbox,
  isPersonsComputer,
  machinesApi,
  NO_SANDBOX,
  sandboxChoices,
  traitsInWords,
  type Machine,
  type MachineKind,
  type MachineKinds,
} from "./MachinesModel";
import { TaskDialog } from "./settingsDialog";
import { workspaceLabel, type DoCodeWorkspaces, type WorkspaceSummary } from "./workspaces";

const REFRESH_MS = 5_000;
const DELETE_REASON = "Only whoever added a machine, or an admin, can delete it.";
const NO_KINDS_REASON = "This deployment offers no kind of machine to add.";

export function MachinesSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) =>
        state.workspace === null ? null : (
          <MachinesPage key={state.workspace.id} state={state} workspace={state.workspace} />
        )
      }
    </DoCodeSettingsPage>
  );
}

const personName = (workspace: WorkspaceSummary, id: string | null): string =>
  workspace.members.find((member) => member.id === id)?.name ?? "someone no longer here";

function MachinesPage({
  state,
  workspace,
}: {
  readonly state: DoCodeWorkspaces;
  readonly workspace: WorkspaceSummary;
}) {
  const list = useApiQuery(`machines:${workspace.id}`, (signal) =>
    machinesApi.list(workspace.id, signal),
  );
  const kinds = useApiQuery(`machine-kinds:${workspace.id}`, (signal) =>
    machinesApi.kinds(workspace.id, signal),
  );
  const { reload } = list;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Machine | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const all = (list.data?.machines ?? []).filter((machine) => machine.workspaceId === workspace.id);
  const owned = all.filter((machine) => machine.owner === "workspace");
  const shared = all.filter((machine) => isPersonsComputer(machine) && machine.shared);
  const offered = kinds.data?.kinds ?? [];
  // A kind every thread has its own of is named in the list, and is not one to add.
  const addable = addableKinds(offered);
  const labelOf = (machine: Machine) =>
    offered.find((kind) => kind.id === machine.connector)?.label ?? machine.connector;

  const remove = async () => {
    if (deleting === null) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await machinesApi.remove(deleting.id);
      await reload();
      setDeleting(null);
    } catch (cause) {
      setDeleteError(errorMessage(cause));
    }
    setDeleteBusy(false);
  };

  const addReason = kinds.data !== undefined && addable.length === 0 ? NO_KINDS_REASON : null;

  return (
    <>
      <SettingsNote>
        Machines of {workspaceLabel(workspace)} are there for every thread in it.
      </SettingsNote>
      <SettingsSection
        title="Machines"
        headerAction={
          <DisabledReason reason={addReason}>
            <Button
              size="sm"
              label="Add machine"
              icon={<PlusIcon className="size-4" />}
              isDisabled={kinds.data === undefined || addReason !== null}
              onClick={() => setAdding(true)}
            />
          </DisabledReason>
        }
      >
        {list.error !== null ? <SettingsError>{list.error.message}</SettingsError> : null}
        {kinds.error !== null ? <SettingsError>{kinds.error.message}</SettingsError> : null}
        {list.data === undefined ? (
          list.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : null
        ) : owned.length === 0 ? (
          <SettingsEmptyRow>This workspace has no machines of its own.</SettingsEmptyRow>
        ) : (
          <MachinesList label="Workspace machines">
            {owned.map((machine) => {
              const mayDelete = state.isAdmin || machine.ownerId === state.me?.id;
              return (
                <MachinesListRow
                  key={machine.id}
                  name={machine.name}
                  marks={<MachinesStatus online={machine.online} on="Up" off="Stopped" />}
                  lines={[
                    `${labelOf(machine)} · ${traitsInWords(machine.traits)}`,
                    capabilitiesInWords(machine.report),
                    `Added by ${personName(workspace, machine.ownerId)} on ${addedOn(machine.createdAt)}`,
                  ]}
                  controls={
                    <DisabledReason reason={mayDelete ? null : DELETE_REASON}>
                      <Button
                        size="sm"
                        variant="ghost"
                        label={`Delete ${machine.name}`}
                        isDisabled={!mayDelete}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleting(machine);
                        }}
                      >
                        Delete
                      </Button>
                    </DisabledReason>
                  }
                />
              );
            })}
          </MachinesList>
        )}
      </SettingsSection>

      {kinds.data !== undefined ? (
        <SandboxDefaultSection
          workspace={workspace}
          kinds={kinds.data}
          adminOnlyReason={state.adminOnlyReason}
          onSaved={(chosen) => kinds.setData({ ...kinds.data!, default: chosen })}
        />
      ) : null}

      {shared.length > 0 ? (
        <SettingsSection title="Computers people share">
          <MachinesList label="Computers people share">
            {shared.map((machine) => (
              <MachinesListRow
                key={machine.id}
                name={machine.name}
                marks={
                  <>
                    <MachinesStatus online={machine.online ?? false} on="Online" off="Offline" />
                    {machine.readOnly ? <Mark variant="warning">Read-only</Mark> : null}
                  </>
                }
                lines={[
                  `${personName(workspace, machine.ownerId)}'s computer · ${traitsInWords(machine.traits)}`,
                  machine.ownerId === state.me?.id
                    ? "Yours: change who can use it under Computers."
                    : "Its owner decides who can use it.",
                ]}
              />
            ))}
          </MachinesList>
        </SettingsSection>
      ) : null}

      {adding ? (
        <AddMachineDialog
          workspace={workspace}
          kinds={addable}
          onClose={() => setAdding(false)}
          onAdded={async () => {
            await reload();
            setAdding(false);
          }}
        />
      ) : null}
      <MachinesConfirm
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? "this machine"}?`}
        description="It is deleted at its provider with everything on it. Threads working on it lose what they had there."
        confirmLabel="Delete"
        busy={deleteBusy}
        error={deleteError}
        onConfirm={() => void remove()}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

/**
 * What a thread that is given no machine starts for itself: the deployment's kind unless the
 * workspace's admins chose another, or none at all.
 */
function SandboxDefaultSection({
  workspace,
  kinds,
  adminOnlyReason,
  onSaved,
}: {
  readonly workspace: WorkspaceSummary;
  readonly kinds: MachineKinds;
  readonly adminOnlyReason: string | null;
  readonly onSaved: (chosen: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = sandboxChoices(kinds);
  const chosen = chosenSandbox(kinds);

  const choose = async (value: unknown) => {
    const choice = choices.find((item) => item.value === value);
    if (choice === undefined || choice.value === chosen.value) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await machinesApi.setDefault({ workspaceId: workspace.id, kind: choice.kind });
      onSaved(saved.default);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  return (
    <SettingsSection title="Sandboxes">
      <SettingsError>{kinds.misnamed}</SettingsError>
      <SettingsRow
        title="Default for new threads' sandboxes"
        description={
          kinds.default === NO_SANDBOX
            ? "Threads get no sandbox of their own: they work on the machines above, or on a computer someone has paired."
            : "A thread that is given no machine starts a sandbox of its own, of this kind."
        }
        control={
          <DisabledReason reason={adminOnlyReason}>
            <Selector
              presentation="adaptive"
              size="sm"
              label="Default for new threads' sandboxes"
              isLabelHidden
              value={chosen.value}
              isDisabled={adminOnlyReason !== null || saving}
              options={choices.map((choice) => ({ value: choice.value, label: choice.label }))}
              onChange={(value) => void choose(value)}
            />
          </DisabledReason>
        }
      />
      <SettingsError>{error}</SettingsError>
    </SettingsSection>
  );
}

function AddMachineDialog({
  workspace,
  kinds,
  onClose,
  onAdded,
}: {
  readonly workspace: WorkspaceSummary;
  readonly kinds: ReadonlyArray<MachineKind>;
  readonly onClose: () => void;
  readonly onAdded: () => Promise<void>;
}) {
  const [kindId, setKindId] = useState(kinds[0]?.id ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = kinds.find((item) => item.id === kindId) ?? null;

  const add = async () => {
    if (kind === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const wanted = name.trim();
      await machinesApi.create({
        workspaceId: workspace.id,
        kind: kind.id,
        ...(wanted.length > 0 ? { name: wanted } : {}),
      });
      await onAdded();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <TaskDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title="Add a machine"
      subtitle={`It is added to ${workspaceLabel(workspace)}, for every thread in it.`}
      onSubmit={() => void add()}
      footer={
        <>
          <Button variant="ghost" label="Cancel" isDisabled={busy} onClick={onClose} />
          <Button
            type="submit"
            variant="primary"
            label="Add machine"
            isLoading={busy}
            isDisabled={kind === null}
          >
            {busy ? "Starting" : "Add machine"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <Selector
          presentation="adaptive"
          label="Kind"
          value={kindId}
          isDisabled={busy}
          placeholder="Choose a kind"
          options={kinds.map((item) => ({ value: item.id, label: item.label }))}
          onChange={(value) => {
            setKindId(value);
            setError(null);
          }}
        />
        {kind !== null ? (
          <div
            className="space-y-1 text-xs leading-relaxed text-muted-foreground"
            data-machine-kind-about
          >
            <p>{kind.description}</p>
            <p>{traitsInWords(kind.traits)}.</p>
          </div>
        ) : null}
      </div>
      <TextInput
        label="Name"
        isOptional
        description="Agents call the machine by this name. Spaces become hyphens; 40 characters at most."
        autoComplete="off"
        hasSpellCheck={false}
        placeholder={kind?.id ?? ""}
        value={name}
        onChange={(value) => setName(value.slice(0, 40))}
      />
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </TaskDialog>
  );
}
