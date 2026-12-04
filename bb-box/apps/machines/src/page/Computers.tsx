/**
 * Computers, Machines' first page: the member's own computers (what each is, rename, share,
 * read-only, update, remove), those shared with them and whose they are, and how to connect one
 * (the install line, or a code typed by hand). Moved from Do Code's Settings, Computers, as it
 * was, onto Machines' own operations.
 *
 * Machines has no topic of its computers, so the list is read again every 5 s while the page is
 * shown (that is how "Online" follows a computer), when the frame gets the focus back, and after
 * each change made here.
 */
import { Button } from "@astryxdesign/core/Button";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { Client, Me } from "@bb-box/app-kit/frontend";
import { useCall } from "@bb-box/app-kit/react";
import { ConfirmDialog, Group, ListRow, Mark, Page, Row } from "@bb-box/ui";
import { useEffect, useState, type FormEvent } from "react";
import type { MachinesApi } from "../api.ts";
import { TaskDialog } from "./TaskDialog.tsx";
import {
  addedOn,
  capabilitiesInWords,
  NAME_HINT,
  nameOf,
  RUNS_AS,
  sharedInWords,
  whereInWords,
  type Machine,
} from "./words.ts";

/** How often the list is read again while the page is shown. */
const REFRESH_MS = 5_000;
/**
 * How long a computer that was told to update is shown as updating. Its daemon waits up to
 * fifteen minutes for a command a thread is waiting on; after that it did not take, and the
 * button is offered again.
 */
const UPDATE_GIVEN_MS = 16 * 60_000;
const UPDATE_OFFLINE = "This computer is offline. It updates by itself when it next connects.";

const said = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

/** Reads again every `REFRESH_MS` while the page is shown, and when the frame has the focus back. */
function useKeptFresh(reload: () => void) {
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, REFRESH_MS);
    window.addEventListener("focus", reload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
}

export function Computers({
  machines,
  me,
  members,
  pair,
}: {
  readonly machines: Client<MachinesApi>;
  readonly me: Me;
  readonly members: ReadonlyArray<Me>;
  /** Opens the pairing page for a code typed here. */
  readonly pair: (code: string) => void;
}) {
  const list = useCall(machines, "list", {});
  const { reload } = list;
  useKeptFresh(reload);

  const [renaming, setRenaming] = useState<Machine | undefined>(undefined);
  const [sharingId, setSharingId] = useState<string | undefined>(undefined);
  const [removing, setRemoving] = useState<Machine | undefined>(undefined);
  const [rowError, setRowError] = useState<{ id: string; message: string } | undefined>(undefined);
  /** When each computer was told to update. It counts until its daemon is the current one. */
  const [toldAt, setToldAt] = useState<ReadonlyMap<string, number>>(new Map());
  const [askingUpdate, setAskingUpdate] = useState<string | undefined>(undefined);

  // A person's computers: an app's own are not a person's to look after.
  const all = (list.data?.machines ?? []).filter((machine) => machine.owner !== undefined);
  const mine = all.filter((machine) => machine.owner === me.id);
  const theirs = all.filter((machine) => machine.owner !== me.id);
  const sharing = mine.find((machine) => machine.id === sharingId);

  const setReadOnly = async (machine: Machine, readOnly: boolean) => {
    setRowError(undefined);
    try {
      const changed = await machines.call("update", { machine: machine.id, readOnly });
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
      const { told } = await machines.call("daemon.update", { machine: machine.id });
      if (told) setToldAt((before) => new Map(before).set(machine.id, Date.now()));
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

  return (
    <Page title="Computers" description={RUNS_AS}>
      {list.error !== undefined && (
        <p role="alert" className="bbx-refusal">
          {list.error.message}
        </p>
      )}
      {list.data === undefined ? null : mine.length === 0 ? (
        <Group title="Your computers">
          <Text as="p" type="body" color="secondary" className="mx-empty">
            No computers yet. Connect one below to let your threads work on it.
          </Text>
        </Group>
      ) : (
        <Group title="Your computers" list>
          {mine.map((machine) => {
            const behind = machine.daemon === "updating" || machine.daemon === "outdated";
            // Told, and not yet back as the current one: it restarts once it is not busy.
            const updating = behind && Date.now() - (toldAt.get(machine.id) ?? 0) < UPDATE_GIVEN_MS;
            const shared = sharedInWords(machine, members);
            return (
              <ListRow
                key={machine.id}
                data-machine-row={machine.name}
                name={machine.name}
                marks={
                  <>
                    <Online machine={machine} />
                    {machine.readOnly && <Mark tone="warning">Read-only</Mark>}
                    {shared !== null && <Mark>{shared}</Mark>}
                    {behind && (
                      <Mark tone="warning">{updating ? "Updating" : "Update available"}</Mark>
                    )}
                  </>
                }
                lines={[
                  whereInWords(machine),
                  `Paired on ${addedOn(machine.createdAt)}`,
                  machine.readOnly
                    ? "Threads can read files here but not change them or run commands."
                    : capabilitiesInWords(machine),
                  updating
                    ? "Updating the program on this computer. It restarts as soon as no thread is waiting on it."
                    : machine.daemon === "outdated"
                      ? "The program on this computer is out of date and does not update itself. Run the install command below on it again."
                      : null,
                  rowError?.id === machine.id ? (
                    <span role="alert" className="bbx-refusal">
                      {rowError.message}
                    </span>
                  ) : null,
                ]}
                end={
                  <>
                    {machine.daemon === "updating" && (
                      <Button
                        size="sm"
                        label={`Update ${machine.name} now`}
                        {...(machine.online ? {} : { tooltip: UPDATE_OFFLINE })}
                        isDisabled={!machine.online || updating}
                        isLoading={updating || askingUpdate === machine.id}
                        onClick={() => void update(machine)}
                      >
                        {updating ? "Updating" : "Update now"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      label={`Share ${machine.name}`}
                      onClick={() => {
                        setRowError(undefined);
                        setSharingId(machine.id);
                      }}
                    >
                      Share
                    </Button>
                  </>
                }
                menu={[
                  { label: "Rename", onClick: () => setRenaming(machine) },
                  machine.readOnly
                    ? {
                        label: "Let threads change files",
                        onClick: () => void setReadOnly(machine, false),
                      }
                    : { label: "Make read-only", onClick: () => void setReadOnly(machine, true) },
                  { type: "divider" },
                  {
                    label: "Remove",
                    variant: "destructive",
                    onClick: () => setRemoving(machine),
                  },
                ]}
              />
            );
          })}
        </Group>
      )}

      {theirs.length > 0 && (
        <Group title="Shared with you" list>
          {theirs.map((machine) => (
            <ListRow
              key={machine.id}
              data-machine-row={machine.name}
              name={machine.name}
              marks={
                <>
                  <Online machine={machine} />
                  {machine.readOnly && <Mark tone="warning">Read-only</Mark>}
                </>
              }
              lines={[
                `${nameOf(members, machine.owner)}'s computer`,
                whereInWords(machine),
                machine.readOnly
                  ? "Your threads can read files here but not change them or run commands."
                  : "Your threads run commands here as the user its program was started by.",
              ]}
            />
          ))}
        </Group>
      )}

      <Connect machines={machines} pair={pair} />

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

/** Whether its program is connected now: a well mark while it is, a quiet one while not. */
function Online({ machine }: { readonly machine: Machine }) {
  return (
    <span data-machine-status={machine.online ? "on" : "off"}>
      <Mark tone={machine.online ? "success" : "neutral"}>
        {machine.online ? "Online" : "Offline"}
      </Mark>
    </span>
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
      footer={<Button variant="primary" label="Done" onClick={onClose} />}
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
          void change("everyone", () => machines.call("update", { machine: machine.id, shared }))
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
                machines.call("share", { machine: machine.id, member: member.id, shared }),
              )
            }
          />
        ))
      )}
      {error !== undefined && (
        <p role="alert" className="bbx-refusal">
          {error}
        </p>
      )}
    </TaskDialog>
  );
}

/**
 * Connecting a computer: the line Machines hands out, run there, prints a link to the pairing
 * page and a code; the code can also be typed here.
 */
function Connect({
  machines,
  pair,
}: {
  readonly machines: Client<MachinesApi>;
  readonly pair: (code: string) => void;
}) {
  const install = useCall(machines, "install", {});
  const command = install.data?.command;
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState("");
  const typed = code.trim();

  const open = (event: FormEvent) => {
    event.preventDefault();
    if (typed.length > 0) pair(typed);
  };

  return (
    <Group title="Connect a computer">
      <Row
        title="Run this on the computer"
        description="It needs Node.js 20 or newer. Run it as the user whose files threads should work with: commands run as that user. It prints a link and a code: open the link while signed in and confirm."
      />
      {install.error !== undefined && (
        <p role="alert" className="bbx-refusal mx-line">
          {install.error.message}
        </p>
      )}
      {command !== undefined && (
        <div className="mx-line mx-command">
          <code aria-label="Command to connect a computer">{command}</code>
          <Button
            size="sm"
            label={copied ? "Copied" : "Copy"}
            onClick={() =>
              void navigator.clipboard?.writeText(command).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          />
        </div>
      )}
      <Row
        title="Pairing code"
        description="If the link cannot be opened on this device, type the code the computer printed."
        end={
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
            <Button size="sm" type="submit" label="Continue" isDisabled={typed.length === 0} />
          </form>
        }
      />
    </Group>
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
      {error !== undefined && (
        <p role="alert" className="bbx-refusal">
          {error}
        </p>
      )}
    </TaskDialog>
  );
}
