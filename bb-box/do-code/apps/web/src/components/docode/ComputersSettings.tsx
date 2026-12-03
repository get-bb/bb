/**
 * Do Code's own: the computers a person has paired, and those others shared with them. Which
 * are online, who else may use them (everyone, or members one by one), read-only, renaming,
 * updating and removing them, and how another is connected: the one-line command bb box's
 * Machines hands out, or a pairing code typed by hand. A thread runs commands on a computer as
 * the user its program runs as, so sharing a computer shares what is on it: the page says so
 * where a person shares one.
 */
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { CheckIcon, CopyIcon } from "~/lib/icons";
import { errorMessage, useApiQuery } from "./api";
import {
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
  addedOn,
  capabilitiesInWords,
  isPersonsComputer,
  MACHINE_NAME_HINT,
  machinesApi,
  platformLabel,
  sharedInWords,
  type Machine,
} from "./MachinesModel";
import { TaskDialog } from "./settingsDialog";
import type { DoCodeMe } from "./me";
import { usePeople, type PeopleMember } from "./people/store";

/** How often the list is asked again, so that "Online" follows the computer. */
const REFRESH_MS = 5_000;

/**
 * How long a computer that was told to update is shown as updating. Its daemon waits up to
 * fifteen minutes for a command a thread is waiting on; after that it did not take, and the
 * button is offered again.
 */
const UPDATE_GIVEN_MS = 16 * 60_000;
const UPDATE_OFFLINE_REASON =
  "This computer is offline. It updates by itself when it next connects.";

/** What a thread does on a computer, said once at the top of the page. */
const RUNS_AS =
  "A thread runs commands on a computer as the user its program was started by, and can read and change whatever that user can. Sharing a computer shares what is on it.";

/** Where a computer is: its system and its home folder. */
const whereInWords = (machine: Machine): string | null =>
  machine.report ? `${platformLabel(machine.report.platform)}, home ${machine.report.home}` : null;

export function ComputersSettings() {
  return (
    <DoCodeSettingsPage scope="you">
      {(state) => <ComputersPage state={state} />}
    </DoCodeSettingsPage>
  );
}

function ComputersPage({ state }: { readonly state: DoCodeMe }) {
  const { members } = usePeople();
  const list = useApiQuery("computers", (signal) => machinesApi.list(signal));
  const { reload } = list;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  const [renaming, setRenaming] = useState<Machine | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Machine | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  /** When each computer was told to update. It counts until its daemon is the current one. */
  const [toldAt, setToldAt] = useState<ReadonlyMap<string, number>>(new Map());
  const [askingUpdateId, setAskingUpdateId] = useState<string | null>(null);

  const all = (list.data?.machines ?? []).filter(isPersonsComputer);
  const mine = all.filter((machine) => machine.ownerId === state.me?.id);
  const theirs = all.filter((machine) => machine.ownerId !== state.me?.id);
  const sharing = mine.find((machine) => machine.id === sharingId) ?? null;
  const nameOf = (id: string | null) =>
    members.find((member) => member.id === id)?.name ?? "Someone no longer here";

  const setReadOnly = async (machine: Machine, readOnly: boolean) => {
    setRowError(null);
    try {
      const changed = await machinesApi.update(machine.id, { readOnly });
      await reload();
      // A daemon started read-only keeps it so, whatever is chosen here.
      if (!readOnly && changed.readOnly) {
        setRowError({
          id: machine.id,
          message: `The program on ${machine.name} was started read-only, so it stays read-only. Start it again without --read-only to let threads change files there.`,
        });
      }
    } catch (cause) {
      setRowError({ id: machine.id, message: errorMessage(cause) });
    }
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
        <SettingsNote className="pt-3">{RUNS_AS}</SettingsNote>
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
              const behind = machine.daemon === "updating" || machine.daemon === "outdated";
              // Told, and not yet back as the current one: it restarts once it is not busy.
              const updating =
                behind && Date.now() - (toldAt.get(machine.id) ?? 0) < UPDATE_GIVEN_MS;
              const shared = sharedInWords(machine);
              return (
                <MachinesListRow
                  key={machine.id}
                  name={machine.name}
                  marks={
                    <>
                      <MachinesStatus online={machine.online ?? false} on="Online" off="Offline" />
                      {machine.readOnly ? <Mark variant="warning">Read-only</Mark> : null}
                      {shared === null ? null : <Mark variant="neutral">{shared}</Mark>}
                      {behind ? (
                        <Mark variant="warning">{updating ? "Updating" : "Update available"}</Mark>
                      ) : null}
                    </>
                  }
                  lines={[
                    whereInWords(machine),
                    `Paired on ${addedOn(machine.createdAt)}`,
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
                      <Button
                        size="sm"
                        variant="secondary"
                        label={`Share ${machine.name}`}
                        onClick={() => {
                          setRowError(null);
                          setSharingId(machine.id);
                        }}
                      >
                        Share
                      </Button>
                      <MoreMenu
                        size="sm"
                        label={`More actions for ${machine.name}`}
                        alignment="end"
                        items={[
                          { label: "Rename", onClick: () => setRenaming(machine) },
                          machine.readOnly
                            ? {
                                label: "Let threads change files",
                                onClick: () => void setReadOnly(machine, false),
                              }
                            : {
                                label: "Make read-only",
                                onClick: () => void setReadOnly(machine, true),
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

      {theirs.length > 0 ? (
        <SettingsSection title="Shared with you">
          <MachinesList label="Shared with you">
            {theirs.map((machine) => (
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
                  `${nameOf(machine.ownerId)}'s computer`,
                  whereInWords(machine),
                  machine.readOnly
                    ? "Your threads can read files here but not change them or run commands."
                    : "Your threads run commands here as the user its program was started by.",
                ]}
              />
            ))}
          </MachinesList>
        </SettingsSection>
      ) : null}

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
      {sharing !== null ? (
        <ShareDialog
          key={sharing.id}
          machine={sharing}
          others={members.filter((member) => member.id !== state.me?.id)}
          onChanged={reload}
          onClose={() => setSharingId(null)}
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
 * Who may use a computer: everyone here, or members one by one. Machines' own words say what
 * that lets them do. Each switch is sent as it is turned, and the list follows the answer.
 */
function ShareDialog({
  machine,
  others,
  onChanged,
  onClose,
}: {
  readonly machine: Machine;
  readonly others: ReadonlyArray<PeopleMember>;
  readonly onChanged: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const withMember = new Set((machine.sharedWith ?? []).map((one) => one.id));

  const change = async (key: string, act: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await act();
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(null);
  };

  return (
    <TaskDialog
      open
      purpose="info"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      width={460}
      title={`Share ${machine.name}`}
      subtitle={
        machine.sharing ??
        `Whoever it is shared with runs commands on ${machine.name} as the user its program was started by, and can read and change whatever that user can.`
      }
      footer={<Button variant="primary" label="Done" onClick={onClose} />}
      data-share-dialog={machine.name}
    >
      <div className="flex flex-col gap-3">
        <Switch
          size="sm"
          label="Everyone here"
          description="Every member's threads may use it."
          value={machine.shared}
          isDisabled={busy !== null}
          onChange={(shared) =>
            void change("everyone", () => machinesApi.update(machine.id, { shared }))
          }
        />
        {machine.shared ? null : others.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody else is a member here yet.</p>
        ) : (
          others.map((member) => (
            <Switch
              key={member.id}
              size="sm"
              label={member.name}
              description={member.email}
              value={withMember.has(member.id)}
              isDisabled={busy !== null}
              onChange={(shared) =>
                void change(member.id, () => machinesApi.share(machine.id, member.id, shared))
              }
            />
          ))
        )}
        {error !== null ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </div>
    </TaskDialog>
  );
}

/**
 * Connecting a computer: the line bb box's Machines hands out, run there, prints a link to the
 * pairing page and a code; the code can also be typed here.
 */
function ConnectSection() {
  const router = useRouter();
  const install = useApiQuery("computers-install", (signal) => machinesApi.install(signal));
  const command = install.data?.command ?? null;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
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
        description="It needs Node.js 20 or newer. Run it as the user whose files threads should work with: commands run as that user. It prints a link and a code: open the link while signed in and confirm."
      >
        {install.error !== null ? <SettingsError>{install.error.message}</SettingsError> : null}
        {command === null ? null : (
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
        )}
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
