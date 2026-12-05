/**
 * Computers, Machines' first page: the member's own computers (what each is, rename, share,
 * read-only, update, remove), those shared with them and whose they are, and how to connect one
 * (the install line, or a code typed by hand). Moved from Agents' Settings, Computers, as it
 * was, onto Machines' own operations.
 *
 * The list is read again when Machines says one of the member's computers changed (its topic
 * `computers`, on her own key: named, shared, read-only, its daemon, online or offline, removed),
 * when events were missed, when the frame gets the focus back, and after each change made here.
 */
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { Client, Me } from "@bb-box/app-kit/frontend";
import { useCall } from "@bb-box/app-kit/react";
import {
  Card,
  ConfirmDialog,
  CopyLine,
  EmptyRow,
  Mark,
  MetaDot,
  MetaLine,
  Note,
  Page,
  Refusal,
  Row,
  Section,
  TaskDialog,
} from "@bb-box/ui";
import {
  LaptopIcon,
  PlusSignIcon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState, type FormEvent } from "react";
import type { MachinesApi } from "../api.ts";
import { browserPage, followFresh } from "./follow.ts";
import {
  NAME_HINT,
  nameOf,
  RUNS_AS,
  sharedInWords,
  platformLabel,
  TURNED_OFF,
  type Machine,
} from "./words.ts";

/**
 * How long a computer that was told to update is shown as updating. Its daemon waits up to
 * fifteen minutes for a command a thread is waiting on; after that it did not take, and the
 * button is offered again.
 */
const UPDATE_GIVEN_MS = 16 * 60_000;
const CONNECT_DESCRIPTION =
  "It needs Node.js 20 or newer. Run it as the user whose files threads should work with: commands run as that user.";
const UPDATE_OFFLINE =
  "This computer is offline. It updates by itself when it next connects.";

const said = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

/**
 * Reads again when Machines says a computer of the member's changed (`computers`, keyed by her
 * id), when events were missed, when the page is seen again, and once the follow is there; a
 * follow that fails is tried again (follow.ts).
 */
function useKeptFresh(
  machines: Client<MachinesApi>,
  member: string,
  reload: () => void,
) {
  useEffect(
    () =>
      followFresh({
        subscribe: (changed, gone) =>
          machines.subscribe("computers", member, () => changed(), {
            onGone: gone,
          }),
        reload,
        page: browserPage,
        failed: (failure) =>
          console.warn("machines: computers not followed yet", failure),
      }),
    [machines, member, reload],
  );
}

export function Computers({
  machines,
  me,
  members,
  membersRead = true,
  pair,
}: {
  readonly machines: Client<MachinesApi>;
  readonly me: Me;
  readonly members: ReadonlyArray<Me>;
  /** Whether the members have been read (or could not be): who a computer is shared with. */
  readonly membersRead?: boolean;
  /** Opens the pairing page for a code typed here. */
  readonly pair: (code: string) => void;
}) {
  const list = useCall(machines, "list", {});
  const install = useCall(machines, "install", {});
  const { reload } = list;
  useKeptFresh(machines, me.id, reload);

  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Machine | undefined>(undefined);
  const [sharingId, setSharingId] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState<Machine | undefined>(undefined);
  const [rowError, setRowError] = useState<
    { id: string; message: string } | undefined
  >(undefined);
  /** When each computer was told to update. It counts until its daemon is the current one. */
  const [toldAt, setToldAt] = useState<ReadonlyMap<string, number>>(new Map());
  const [askingUpdate, setAskingUpdate] = useState<string | undefined>(
    undefined,
  );

  // A person's computers: an app's own are not a person's to look after.
  const all = (list.data?.machines ?? []).filter(
    (machine) => machine.owner !== undefined,
  );
  const mine = all.filter((machine) => machine.owner === me.id);
  const ordered = [
    ...all.filter((machine) => machine.server),
    ...mine.filter((machine) => !machine.server),
    ...all.filter((machine) => !machine.server && machine.owner !== me.id),
  ];
  const sharing = mine.find((machine) => machine.id === sharingId);

  const setReadOnly = async (machine: Machine, readOnly: boolean) => {
    setRowError(undefined);
    try {
      const changed = await machines.call("update", {
        machine: machine.id,
        readOnly,
      });
      reload();
      // A daemon started read-only keeps it so, whatever is chosen here.
      if (!readOnly && changed.readOnly) {
        setRowError({
          id: machine.id,
          message: `The program on ${machine.name} was started read-only, so it stays read-only. Start it again without --read-only to let threads change files there.`,
        });
      }
    } catch (failure) {
      setRowError({ id: machine.id, message: said(failure) });
    }
  };

  const update = async (machine: Machine) => {
    setAskingUpdate(machine.id);
    setRowError(undefined);
    try {
      const { told } = await machines.call("daemon.update", {
        machine: machine.id,
      });
      if (told)
        setToldAt((before) => new Map(before).set(machine.id, Date.now()));
      else {
        setRowError({
          id: machine.id,
          message:
            "The program on this computer could not be told to update. Check that it is running, or run the install command there again.",
        });
      }
    } catch (failure) {
      setRowError({ id: machine.id, message: said(failure) });
    }
    setAskingUpdate(undefined);
  };

  const connect = {
    command: install.data?.command,
    error: install.error?.message,
    pair,
  };
  const openShare = (machine: Machine) => {
    setRowError(undefined);
    setSharingId(machine.id);
  };

  // The page's sections are drawn once their first answers are in (the computers, the line to
  // connect one, and the members their sharing names), together: not drawn and then filled in,
  // which moved "Connect a computer" down as the list came.
  const answered = (read: { data?: unknown; error?: unknown }) =>
    read.data !== undefined || read.error !== undefined;
  if (!answered(list) || !answered(install) || !membersRead)
    return <Page title="Machines">{null}</Page>;

  return (
    <Page title="Machines">
      <Section
        title="Computers"
        end={
          <Button
            size="sm"
            variant="secondary"
            label="Add a computer"
            icon={<HugeiconsIcon icon={PlusSignIcon} size={16} aria-hidden />}
            onClick={() => setAdding(true)}
          />
        }
      >
        <Note title="Where threads run">{RUNS_AS}</Note>
        {list.error !== undefined && <Refusal>{list.error.message}</Refusal>}
        {list.data === undefined ? null : ordered.length === 0 ? (
          <Card data-computers-empty="">
            <EmptyRow>
              No computers yet. Connect one to let your threads work on it.
            </EmptyRow>
          </Card>
        ) : (
          <ul className="mx-computers" aria-label="Computers" role="list">
            {ordered.map((machine) => {
              const owned = machine.owner === me.id;
              const share = owned ? sharedInWords(machine, members) : null;
              const updating =
                machine.daemon === "updating" &&
                Date.now() - (toldAt.get(machine.id) ?? 0) < UPDATE_GIVEN_MS;
              return (
                <li key={machine.id}>
                  <Card>
                    <Row
                      strong
                      data-machine-row={machine.name}
                      start={
                        <HugeiconsIcon
                          icon={machine.server ? ServerStack01Icon : LaptopIcon}
                          size={16}
                          aria-hidden
                        />
                      }
                      title={
                        <>
                          <span>{machine.name}</span>
                          {machine.server && (
                            <span title="The computer bb box runs on">
                              <Mark>this one</Mark>
                            </span>
                          )}
                        </>
                      }
                      description={
                        <>
                          <ComputerFacts
                            machine={machine}
                            sharing={
                              owned
                                ? (share ?? "Only you")
                                : `${nameOf(members, machine.owner)}'s computer`
                            }
                            privateComputer={owned && share === null}
                            update={
                              owned &&
                              (machine.daemon === "updating" ||
                                machine.daemon === "outdated")
                                ? updating
                                  ? "Updating"
                                  : "Update available"
                                : undefined
                            }
                          />
                          <span className="mx-row-message">
                            {machine.off !== null
                              ? TURNED_OFF
                              : machine.readOnly
                                ? "Threads can read files here but not change them or run commands."
                                : owned
                                  ? null
                                  : "Your threads run commands here as the user its program was started by."}
                            {owned && updating && (
                              <span>
                                It restarts as soon as no thread is waiting on
                                it.
                              </span>
                            )}
                            {owned && machine.daemon === "outdated" && (
                              <span>
                                Run the install command below to update the
                                program on this computer.
                              </span>
                            )}
                            {rowError?.id === machine.id && (
                              <Refusal inline>{rowError.message}</Refusal>
                            )}
                          </span>
                        </>
                      }
                      end={
                        owned ? (
                          <>
                            {machine.daemon === "updating" && (
                              <Button
                                size="sm"
                                label={`Update ${machine.name} now`}
                                {...(machine.online
                                  ? {}
                                  : { tooltip: UPDATE_OFFLINE })}
                                isDisabled={!machine.online || updating}
                                isLoading={
                                  updating || askingUpdate === machine.id
                                }
                                onClick={() => void update(machine)}
                              >
                                {updating ? "Updating" : "Update now"}
                              </Button>
                            )}
                            {!machine.shared && (
                              <Button
                                size="sm"
                                variant="secondary"
                                label={`Share ${machine.name}`}
                                onClick={() => openShare(machine)}
                              >
                                Share
                              </Button>
                            )}
                            <MoreMenu
                              size="sm"
                              label={`More actions for ${machine.name}`}
                              alignment="end"
                              items={[
                                {
                                  label: "Rename",
                                  onClick: () => setRenaming(machine),
                                },
                                ...(machine.shared
                                  ? [
                                      {
                                        label: "Share",
                                        onClick: () => openShare(machine),
                                      },
                                    ]
                                  : []),
                                machine.readOnly
                                  ? {
                                      label: "Let threads change files",
                                      onClick: () =>
                                        void setReadOnly(machine, false),
                                    }
                                  : {
                                      label: "Make read-only",
                                      onClick: () =>
                                        void setReadOnly(machine, true),
                                    },
                                { type: "divider" },
                                {
                                  label: "Remove",
                                  variant: "destructive",
                                  onClick: () => setRemoving(machine),
                                },
                              ]}
                            />
                          </>
                        ) : undefined
                      }
                    />
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Connect a computer" description={CONNECT_DESCRIPTION}>
        <Connect {...connect} />
      </Section>

      {adding && (
        <TaskDialog
          title="Add a computer"
          subtitle={CONNECT_DESCRIPTION}
          footer={
            <Button
              size="sm"
              variant="secondary"
              label="Close"
              onClick={() => setAdding(false)}
            />
          }
          onClose={() => setAdding(false)}
        >
          <Connect {...connect} />
        </TaskDialog>
      )}

      {renaming !== undefined && (
        <RenameDialog
          key={renaming.id}
          machines={machines}
          machine={renaming}
          onClose={() => setRenaming(undefined)}
          onRenamed={() => {
            reload();
            setRenaming(undefined);
          }}
        />
      )}
      {sharing !== undefined && (
        <ShareDialog
          key={sharing.id}
          machines={machines}
          machine={sharing}
          others={members.filter((member) => member.id !== me.id)}
          onChanged={reload}
          onClose={() => setSharingId(undefined)}
        />
      )}
      <ConfirmDialog
        open={removing !== undefined}
        title={`Remove ${removing?.name ?? "this computer"}?`}
        description="Threads can no longer work on it, and the program on it is cut off. Its files are not touched. To use it again, pair it again."
        action="Remove"
        onConfirm={async () => {
          await machines.call("delete", { machine: removing!.id });
          reload();
        }}
        onClose={() => setRemoving(undefined)}
      />
    </Page>
  );
}

/** Status first, then the system, home folder, and access, as one wrapped line. */
function ComputerFacts({
  machine,
  sharing,
  privateComputer,
  update,
}: {
  readonly machine: Machine;
  readonly sharing: string;
  readonly privateComputer: boolean;
  readonly update: string | undefined;
}) {
  const status =
    machine.off !== null ? "turned-off" : machine.online ? "on" : "off";
  return (
    <MetaLine>
      <span data-machine-status={status}>
        <MetaDot tone={status === "on" ? "on" : "off"}>
          {status === "turned-off"
            ? "Turned off"
            : machine.online
              ? "Online"
              : "Offline"}
        </MetaDot>
      </span>
      {machine.platform !== null && (
        <span>{platformLabel(machine.platform)}</span>
      )}
      {machine.home !== null && <span>home {machine.home}</span>}
      <span data-tone={privateComputer ? "warning" : undefined}>{sharing}</span>
      {machine.readOnly && <span data-tone="warning">Read-only</span>}
      {update !== undefined && <span data-tone="warning">{update}</span>}
    </MetaLine>
  );
}

/**
 * Who may use a computer: everyone here, or members one by one. Machines' own words say what that
 * lets them do. Each switch is sent as it is turned, and the list follows the answer.
 */
function ShareDialog({
  machines,
  machine,
  others,
  onChanged,
  onClose,
}: {
  readonly machines: Client<MachinesApi>;
  readonly machine: Machine;
  readonly others: ReadonlyArray<Me>;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const withMember = new Set(machine.sharedWith);

  const change = async (key: string, act: () => Promise<unknown>) => {
    setBusy(key);
    setError(undefined);
    try {
      await act();
      onChanged();
    } catch (failure) {
      setError(said(failure));
    }
    setBusy(undefined);
  };

  return (
    <TaskDialog
      title={`Share ${machine.name}`}
      subtitle={machine.sharing}
      footer={
        <Button size="sm" variant="primary" label="Done" onClick={onClose} />
      }
      onClose={onClose}
      data-share-dialog={machine.name}
    >
      <Switch
        size="sm"
        label="Everyone here"
        description="Every member's threads may use it."
        value={machine.shared}
        isDisabled={busy !== undefined}
        onChange={(shared) =>
          void change("everyone", () =>
            machines.call("update", { machine: machine.id, shared }),
          )
        }
      />
      {machine.shared ? null : others.length === 0 ? (
        <Text as="p" type="supporting" color="secondary">
          Nobody else is a member here yet.
        </Text>
      ) : (
        others.map((member) => (
          <Switch
            key={member.id}
            size="sm"
            label={member.name}
            description={member.email}
            value={withMember.has(member.id)}
            isDisabled={busy !== undefined}
            onChange={(shared) =>
              void change(member.id, () =>
                machines.call("share", {
                  machine: machine.id,
                  member: member.id,
                  shared,
                }),
              )
            }
          />
        ))
      )}
      {error !== undefined && <Refusal>{error}</Refusal>}
    </TaskDialog>
  );
}

/**
 * Connecting a computer: the line Machines hands out, run there, prints a link to the pairing
 * page and a code; the code can also be typed here.
 */
function Connect({
  command,
  error,
  pair,
}: {
  readonly command: string | undefined;
  readonly error: string | undefined;
  readonly pair: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  const typed = code.trim();

  const open = (event: FormEvent) => {
    event.preventDefault();
    if (typed.length > 0) pair(typed);
  };

  return (
    <Card>
      <Row
        title="Run this on the computer"
        description="It prints a link and a code: open the link while signed in and confirm."
        under={
          error !== undefined ? (
            <Refusal>{error}</Refusal>
          ) : command !== undefined ? (
            <CopyLine label="Command to connect a computer" value={command} />
          ) : undefined
        }
      />
      <Row
        title="Pairing code"
        description="If the link cannot be opened on this device, type the code the computer printed."
        under={
          <form className="mx-code" onSubmit={open}>
            <TextInput
              size="sm"
              label="Pairing code"
              isLabelHidden
              placeholder="ABCD-EFGH"
              autoCapitalize="characters"
              autoComplete="off"
              hasSpellCheck={false}
              value={code}
              onChange={setCode}
            />
            <Button
              size="sm"
              type="submit"
              variant="primary"
              label="Continue"
              isDisabled={typed.length === 0}
            />
          </form>
        }
      />
    </Card>
  );
}

function RenameDialog({
  machines,
  machine,
  onClose,
  onRenamed,
}: {
  readonly machines: Client<MachinesApi>;
  readonly machine: Machine;
  readonly onClose: () => void;
  readonly onRenamed: () => void;
}) {
  const [name, setName] = useState(machine.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const wanted = name.trim();

  const save = async () => {
    if (wanted.length === 0 || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await machines.call("update", { machine: machine.id, name: wanted });
      onRenamed();
    } catch (failure) {
      setError(said(failure));
      setBusy(false);
    }
  };

  return (
    <TaskDialog
      title={`Rename ${machine.name}`}
      subtitle={`Agents call the computer by this name. ${NAME_HINT}`}
      width={400}
      onClose={() => {
        if (!busy) onClose();
      }}
      onSubmit={() => void save()}
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            label="Cancel"
            isDisabled={busy}
            onClick={onClose}
          />
          <Button
            size="sm"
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
      {error !== undefined && <Refusal>{error}</Refusal>}
    </TaskDialog>
  );
}
