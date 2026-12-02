/**
 * Do Code's own: the computers a person has paired. Which are online, who else may use them,
 * renaming them, moving them to another of the person's workspaces and removing them, and how
 * another is connected: the one-line command the server hands out, or a pairing code typed by
 * hand. Read-only is the server's word: paired so, or said so by the computer's daemon.
 */
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { CheckIcon, CopyIcon } from "~/lib/icons";
import { errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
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
  addedOn,
  capabilitiesInWords,
  isPersonsComputer,
  MACHINE_NAME_HINT,
  machinesApi,
  platformLabel,
  workspaceNameOf,
  type Machine,
} from "./MachinesModel";
import { TaskDialog } from "./settingsDialog";
import { workspaceLabel, type DoCodeWorkspaces, type WorkspaceSummary } from "./workspaces";

/** How often the list is asked again, so that "Online" follows the computer. */
const REFRESH_MS = 5_000;

const PERSONAL_SHARING_REASON =
  "This computer is in your personal workspace, where there is nobody to share it with. Move it to a team to share it there.";
/**
 * How long a computer that was told to update is shown as updating. Its daemon waits up to
 * fifteen minutes for a command a thread is waiting on; after that it did not take, and the
 * button is offered again.
 */
const UPDATE_GIVEN_MS = 16 * 60_000;
const UPDATE_OFFLINE_REASON =
  "This computer is offline. It updates by itself when it next connects.";
const NOWHERE_TO_MOVE_REASON = "You are in no other workspace to move it to.";

export function ComputersSettings() {
  return (
    <DoCodeSettingsPage scope="you">
      {(state) => <ComputersPage state={state} />}
    </DoCodeSettingsPage>
  );
}

function ComputersPage({ state }: { readonly state: DoCodeWorkspaces }) {
  const list = useApiQuery("computers", (signal) => machinesApi.list(undefined, signal));
  const { reload } = list;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  const [renaming, setRenaming] = useState<Machine | null>(null);
  const [moving, setMoving] = useState<Machine | null>(null);
  const [removing, setRemoving] = useState<Machine | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  /** When each computer was told to update. It counts until its daemon is the current one. */
  const [toldAt, setToldAt] = useState<ReadonlyMap<string, number>>(new Map());
  const [askingUpdateId, setAskingUpdateId] = useState<string | null>(null);

  const mine = (list.data?.machines ?? []).filter(
    (machine) => isPersonsComputer(machine) && machine.ownerId === state.me?.id,
  );

  const share = async (machine: Machine, shared: boolean) => {
    if (shared === machine.shared) return;
    setSharingId(machine.id);
    setRowError(null);
    try {
      await machinesApi.update(machine.id, { shared });
      await reload();
    } catch (cause) {
      setRowError({ id: machine.id, message: errorMessage(cause) });
    }
    setSharingId(null);
  };

  const update = async (machine: Machine) => {
    setAskingUpdateId(machine.id);
    setRowError(null);
    try {
      const { told } = await machinesApi.updateDaemon(machine.id);
      if (told) {
        setToldAt((told) => new Map(told).set(machine.id, Date.now()));
      } else {
        setRowError({
          id: machine.id,
          message:
            "The program on this computer could not be told to update. Check that it is running, or run the install command there again.",
        });
      }
    } catch (cause) {
      setRowError({ id: machine.id, message: errorMessage(cause) });
    }
    setAskingUpdateId(null);
  };

  const remove = async () => {
    if (removing === null) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await machinesApi.remove(removing.id);
      await reload();
      setRemoving(null);
    } catch (cause) {
      setRemoveError(errorMessage(cause));
    }
    setRemoveBusy(false);
  };

  return (
    <>
      <SettingsSection title="Your computers">
        {list.error !== null ? <SettingsError>{list.error.message}</SettingsError> : null}
        {list.data === undefined ? (
          list.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : null
        ) : mine.length === 0 ? (
          <SettingsEmptyRow>
            No computers yet. Connect one below to let your threads work on it.
          </SettingsEmptyRow>
        ) : (
          <MachinesList label="Your computers">
            {mine.map((machine) => {
              const workspace = state.workspaces.find((item) => item.id === machine.workspaceId);
              const team = workspace !== undefined && workspace.kind === "team" ? workspace : null;
              const where = workspaceNameOf(state.workspaces, machine.workspaceId);
              const elsewhere = state.workspaces.some((item) => item.id !== machine.workspaceId);
              const behind = machine.daemon === "updating" || machine.daemon === "outdated";
              // Told, and not yet back as the current one: it restarts once it is not busy.
              const updating =
                behind && Date.now() - (toldAt.get(machine.id) ?? 0) < UPDATE_GIVEN_MS;
              return (
                <MachinesListRow
                  key={machine.id}
                  name={machine.name}
                  marks={
                    <>
                      <MachinesStatus online={machine.online ?? false} on="Online" off="Offline" />
                      {machine.readOnly ? <Mark variant="warning">Read-only</Mark> : null}
                      {machine.shared && team !== null ? (
                        <Mark variant="info">{`Shared with ${team.name}`}</Mark>
                      ) : null}
                      {behind ? (
                        <Mark variant="warning">{updating ? "Updating" : "Update available"}</Mark>
                      ) : null}
                    </>
                  }
                  lines={[
                    machine.report
                      ? `${platformLabel(machine.report.platform)} · ${machine.report.home}`
                      : null,
                    // Where it is now, which a move changes, and when it was paired, which stands.
                    `In ${where} · paired on ${addedOn(machine.createdAt)}`,
                    machine.readOnly
                      ? "Threads can read files here but not change them or run commands."
                      : capabilitiesInWords(machine.report),
                    updating
                      ? "Updating the program on this computer. It restarts as soon as no thread is waiting on it."
                      : machine.daemon === "outdated"
                        ? "The program on this computer is out of date and does not update itself. Run the install command below on it again."
                        : null,
                    rowError?.id === machine.id ? (
                      <span role="alert" className="text-destructive-foreground">
                        {rowError.message}
                      </span>
                    ) : null,
                  ]}
                  controls={
                    <>
                      {machine.daemon === "updating" ? (
                        <Button
                          size="sm"
                          label={`Update ${machine.name} now`}
                          {...(machine.online === true ? {} : { tooltip: UPDATE_OFFLINE_REASON })}
                          isDisabled={machine.online !== true || updating}
                          isLoading={updating || askingUpdateId === machine.id}
                          onClick={() => void update(machine)}
                        >
                          {updating ? "Updating" : "Update now"}
                        </Button>
                      ) : null}
                      <DisabledReason reason={team === null ? PERSONAL_SHARING_REASON : null}>
                        <Selector
                          presentation="adaptive"
                          size="sm"
                          variant="secondary"
                          label={`Who can use ${machine.name}`}
                          isLabelHidden
                          value={machine.shared && team !== null ? "shared" : "private"}
                          isDisabled={team === null || sharingId === machine.id}
                          options={[
                            { value: "private", label: "Only my threads" },
                            ...(team !== null
                              ? [{ value: "shared", label: `Everyone in ${team.name}` }]
                              : []),
                          ]}
                          onChange={(value) => void share(machine, value === "shared")}
                        />
                      </DisabledReason>
                      <MoreMenu
                        size="sm"
                        label={`More actions for ${machine.name}`}
                        alignment="end"
                        items={[
                          { label: "Rename", onClick: () => setRenaming(machine) },
                          {
                            label: "Move",
                            isDisabled: !elsewhere,
                            ...(elsewhere ? {} : { description: NOWHERE_TO_MOVE_REASON }),
                            onClick: () => setMoving(machine),
                          },
                          { type: "divider" },
                          {
                            label: "Remove",
                            variant: "destructive",
                            onClick: () => {
                              setRemoveError(null);
                              setRemoving(machine);
                            },
                          },
                        ]}
                      />
                    </>
                  }
                />
              );
            })}
          </MachinesList>
        )}
      </SettingsSection>

      <ConnectSection />

      {renaming !== null ? (
        <RenameDialog
          key={renaming.id}
          machine={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={async () => {
            await reload();
            setRenaming(null);
          }}
        />
      ) : null}
      {moving !== null ? (
        <MoveDialog
          key={moving.id}
          machine={moving}
          workspaces={state.workspaces}
          onClose={() => setMoving(null)}
          onMoved={async () => {
            await reload();
            setMoving(null);
          }}
        />
      ) : null}
      <MachinesConfirm
        open={removing !== null}
        title={`Remove ${removing?.name ?? "this computer"}?`}
        description="Threads can no longer work on it, and the program on it is cut off. Its files are not touched. To use it again, pair it again."
        confirmLabel="Remove"
        busy={removeBusy}
        error={removeError}
        onConfirm={() => void remove()}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

/**
 * Where a computer's daemon reaches Do Code: the backend's open route for computers, which the
 * platform serves to callers that are not a member (bb-next/docs/protocol/3-live.md, "Open
 * routes"), on the platform's own address. The daemon's install script and the daemon itself
 * are under it.
 */
const COMPUTERS_DOOR = `${window.location.origin}/open/do-code/computers`;

function ConnectSection() {
  const router = useRouter();
  const command = `curl -fsSL ${COMPUTERS_DOOR}/install.sh | sh`;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  // The command downloads the daemon from the server, which hands one out only if it was
  // built with it. A server that was not says so here, before the command fails over there.
  const daemon = useApiQuery("daemon-version", async (signal) => {
    const response = await fetch(`${COMPUTERS_DOOR}/daemon-version`, { signal });
    return { handedOut: response.status !== 404 };
  });
  const [code, setCode] = useState("");
  const typed = code.trim();

  const open = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (typed.length === 0) return;
    router.history.push(`/pair?code=${encodeURIComponent(typed.toUpperCase())}`);
  };

  return (
    <SettingsSection title="Connect a computer">
      <SettingsRow
        title="Run this on the computer"
        description="It needs Node.js 20 or newer. The command prints a link and a code: open the link while signed in and confirm."
      >
        <div className="mt-3 mb-2 flex items-center gap-2">
          <code
            aria-label="Command to connect a computer"
            className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg border border-border bg-muted px-3 py-1.5 font-mono text-xs text-foreground"
          >
            {command}
          </code>
          <Button
            size="sm"
            label={isCopied ? "Copied" : "Copy"}
            icon={isCopied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
            onClick={() => copyToClipboard(command)}
          />
        </div>
        {daemon.data?.handedOut === false ? (
          <p role="status" className="mb-2 text-xs leading-relaxed text-warning-foreground">
            This server was built without the daemon, so the command has nothing to download.
            Whoever runs the server can build the daemon and restart it.
          </p>
        ) : null}
      </SettingsRow>
      <SettingsRow
        title="Pairing code"
        description="If the link cannot be opened on this device, type the code the computer printed."
        control={
          <form className="flex w-full items-center gap-2 sm:w-auto" onSubmit={open}>
            <TextInput
              size="sm"
              label="Pairing code"
              isLabelHidden
              containerClassName="w-full sm:w-36"
              controlClassName="font-mono"
              placeholder="ABCD-EFGH"
              autoCapitalize="characters"
              autoComplete="off"
              hasSpellCheck={false}
              value={code}
              onChange={setCode}
            />
            <Button size="sm" type="submit" label="Continue" isDisabled={typed.length === 0} />
          </form>
        }
      />
    </SettingsSection>
  );
}

function RenameDialog({
  machine,
  onClose,
  onRenamed,
}: {
  readonly machine: Machine;
  readonly onClose: () => void;
  readonly onRenamed: () => Promise<void>;
}) {
  const [name, setName] = useState(machine.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wanted = name.trim();

  const save = async () => {
    if (wanted.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await machinesApi.update(machine.id, { name: wanted });
      await onRenamed();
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
      width={400}
      title={`Rename ${machine.name}`}
      subtitle={`Agents call the computer by this name. ${MACHINE_NAME_HINT}`}
      onSubmit={() => void save()}
      footer={
        <>
          <Button variant="ghost" label="Cancel" isDisabled={busy} onClick={onClose} />
          <Button
            type="submit"
            variant="primary"
            label="Rename"
            isLoading={busy}
            isDisabled={wanted.length === 0 || wanted === machine.name}
          />
        </>
      }
    >
      <TextInput
        label="Name"
        hasAutoFocus
        autoComplete="off"
        hasSpellCheck={false}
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

/** Moves a paired computer to another workspace its owner is in. */
function MoveDialog({
  machine,
  workspaces,
  onClose,
  onMoved,
}: {
  readonly machine: Machine;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly onClose: () => void;
  readonly onMoved: () => Promise<void>;
}) {
  const others = workspaces.filter((workspace) => workspace.id !== machine.workspaceId);
  const [workspaceId, setWorkspaceId] = useState(others[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = others.find((workspace) => workspace.id === workspaceId) ?? null;

  const move = async () => {
    if (target === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await machinesApi.update(machine.id, { workspaceId: target.id });
      await onMoved();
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
      width={400}
      title={`Move ${machine.name}`}
      subtitle={`Threads in ${workspaceNameOf(workspaces, machine.workspaceId)} can no longer work on it. Where it goes, only your threads can use it until you share it there.`}
      onSubmit={() => void move()}
      footer={
        <>
          <Button variant="ghost" label="Cancel" isDisabled={busy} onClick={onClose} />
          <Button
            type="submit"
            variant="primary"
            label="Move"
            isLoading={busy}
            isDisabled={target === null}
          />
        </>
      }
    >
      <Selector
        presentation="adaptive"
        label="Move to"
        value={workspaceId}
        isDisabled={busy}
        placeholder="Choose a workspace"
        options={others.map((workspace) => ({
          value: workspace.id,
          label: workspaceLabel(workspace),
        }))}
        onChange={(value) => {
          setWorkspaceId(value);
          setError(null);
        }}
      />
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </TaskDialog>
  );
}
