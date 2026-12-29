import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { useLive } from "../live";
import {
  useChange,
  useMe,
  type Access,
  type Invite,
  type Person,
  type Place,
} from "../people";
import { InviteForm } from "./InviteForm";
import { MachinesMenu, type MachineChoice } from "./MachinesMenu";
import { PersonMark } from "./PersonMark";
import { RoleMenu, roleLabel } from "./RoleMenu";

type Entry = Access["people"][number];

const FROM: Record<Entry["from"], string | null> = {
  here: null,
  owner: "Owner of this bb",
  maker: "Started this thread",
  parent: "From the thread above",
  project: "From the project",
  bb: "From this bb",
};

const isFixed = ({ from, role }: Entry) =>
  from === "owner" || from === "maker" || (from === "bb" && role === "admin");

export const keyOf = ({ projectId, threadId }: Place): string =>
  `access:${threadId ?? projectId ?? "bb"}`;

export function PersonRow({
  person,
  detail,
  children,
}: {
  person: Person;
  detail?: string | null;
  children?: ReactNode;
}) {
  const me = useMe();
  return (
    <li className="flex min-h-9 items-center gap-3 py-1.5">
      <PersonMark person={person} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {person.name}
          {person.id === me?.person?.id ? (
            <span className="text-subtle-foreground"> (you)</span>
          ) : null}
        </p>
        {detail == null ? null : (
          <p className="truncate text-xs text-subtle-foreground">{detail}</p>
        )}
      </div>
      {children}
    </li>
  );
}

export function NeedsSignIn() {
  const navigate = useService(Navigate);
  return (
    <div
      role="note"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface-recessed/50 px-3 py-2.5"
    >
      <p className="min-w-0 flex-1 text-xs text-subtle-foreground">
        Turn on Require sign-in before you invite someone. Without it, anyone
        who can reach this bb is its owner.
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => navigate.toSettings({ section: "devices" })}
      >
        Open Devices
      </Button>
    </div>
  );
}

export function InviteRow({
  invite,
  detail,
}: {
  invite: Invite;
  detail: string;
}) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  return (
    <li className="flex min-h-9 items-center gap-3 py-1.5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-dashed border-border">
        <Icon name="Link" className="size-3.5 text-subtle-foreground" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {invite.note === "" ? "Invite link" : invite.note}
        </p>
        <p className="truncate text-xs text-subtle-foreground">{detail}</p>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        aria-label={`Withdraw the invite for ${invite.note || "someone"}`}
        onClick={() =>
          void change(() => sharing.revokeInvite({ inviteId: invite.id }))
        }
      >
        Withdraw
      </Button>
    </li>
  );
}

function AddPerson({
  place,
  people,
}: {
  place: Place;
  people: readonly Person[];
}) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  if (people.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" disabled={busy}>
          <Icon name="Plus" className="size-3.5" />
          Add someone who is here
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {people.map((person) => (
          <DropdownMenuItem
            key={person.id}
            onSelect={() =>
              void change(() =>
                sharing.setRole({
                  ...place,
                  personId: person.id,
                  role: "editor",
                }),
              )
            }
          >
            <PersonMark person={person} small />
            {person.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const RUNS_HERE = "This thread runs here";

function machineChoices(access: Access, entry: Entry): MachineChoice[] {
  const has = new Map(entry.machines.map((machine) => [machine.id, machine]));
  const here = new Set(access.machines.map(({ id }) => id));
  const listed = new Map(
    [...access.machinesToGive, ...entry.machines].map(({ id, name }) => [
      id,
      name,
    ]),
  );
  return [...listed].map(([id, name]) => {
    const machine = has.get(id);
    const own = machine !== undefined && !machine.given;
    return {
      id,
      name,
      checked: machine !== undefined,
      fixed: own,
      ...(own
        ? { detail: "Through another role" }
        : here.has(id)
          ? { detail: RUNS_HERE }
          : {}),
    };
  });
}

const placeWord = (level: Access["place"]["level"]) =>
  level === "server" ? "this bb" : `this ${level}`;

export function PlacePanel({ place }: { place: Place }) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const me = useMe();
  const { error, value: access } = useLive(keyOf(place), () =>
    sharing.access(place),
  );
  const { value: everyone } = useLive("everyone", () => sharing.list());

  if (error !== undefined)
    return (
      <p className="text-sm text-destructive" role="alert">
        {error}
      </p>
    );
  if (access === undefined || everyone === undefined || me === undefined)
    return (
      <p className="text-sm text-subtle-foreground" role="status">
        Loading…
      </p>
    );

  const mayChange = access.role === "admin";
  const people = everyone.people.filter(({ removedAt }) => removedAt === null);
  const word = placeWord(access.place.level);
  const isThread = access.place.level === "thread";
  const writers = access.people.filter(
    ({ from, role }) => from !== "owner" && role !== "viewer",
  );
  const usable = new Map(
    [
      ...access.machines,
      ...(writers[0]?.machines ?? []).filter(({ id }) =>
        writers.every(({ machines }) =>
          machines.some((machine) => machine.id === id),
        ),
      ),
    ].map(({ id, name }) => [id, name]),
  );
  const machines = [...usable.values()];
  const without =
    isThread && access.machinesToGive.length > 0 && machines.length === 0
      ? writers
          .filter((entry) => entry.machines.length === 0)
          .flatMap(({ personId }) =>
            people.filter(({ id }) => id === personId).map(({ name }) => name),
          )
      : [];
  return (
    <div className="space-y-4">
      {access.private ? (
        <p className="text-xs text-subtle-foreground" role="note">
          Private: roles from {word === "this thread" ? "the project" : "bb"}{" "}
          don&apos;t count here. Admins of this bb still see it.
        </p>
      ) : null}
      <ul aria-label={`People with access to ${word}`}>
        {access.people.map((entry) => {
          const person = people.find(({ id }) => id === entry.personId);
          if (person === undefined) return null;
          return (
            <PersonRow
              key={person.id}
              person={person}
              detail={FROM[entry.from]}
            >
              {mayChange &&
              isThread &&
              !isFixed(entry) &&
              entry.role !== "viewer" &&
              access.machinesToGive.length > 0 ? (
                <MachinesMenu
                  choices={machineChoices(access, entry)}
                  label={`Machines with ${person.name}`}
                  busy={busy}
                  onChoose={(hostIds) =>
                    void change(() =>
                      sharing.setRole({
                        ...place,
                        personId: person.id,
                        role: entry.role,
                        hostIds,
                      }),
                    )
                  }
                />
              ) : null}
              {mayChange && !isFixed(entry) ? (
                <RoleMenu
                  role={entry.role}
                  label={`Role of ${person.name}`}
                  disabled={busy}
                  onChoose={(role) =>
                    void change(() =>
                      sharing.setRole({ ...place, personId: person.id, role }),
                    )
                  }
                  onRemove={
                    entry.from === "here"
                      ? {
                          label: `Remove from ${word}`,
                          run: () =>
                            void change(() =>
                              sharing.setRole({
                                ...place,
                                personId: person.id,
                                role: null,
                              }),
                            ),
                        }
                      : undefined
                  }
                />
              ) : (
                <span className="shrink-0 text-xs text-subtle-foreground">
                  {roleLabel(entry.role)}
                </span>
              )}
            </PersonRow>
          );
        })}
        {access.invites.map((invite) => (
          <InviteRow
            key={invite.id}
            invite={invite}
            detail={`${roleLabel(invite.role)}${
              invite.hostIds.length === 0
                ? ""
                : ` with ${access.machinesToGive
                    .filter(({ id }) => invite.hostIds.includes(id))
                    .map(({ name }) => name)
                    .join(", ")}`
            }, not used yet`}
          />
        ))}
      </ul>
      {mayChange ? (
        <>
          {without.length === 0 ? null : (
            <p className="text-xs text-warning" role="note">
              The agents in this thread can&apos;t use your machines while{" "}
              {without.join(" and ")} can write here. Choose the machines they
              should keep.
            </p>
          )}
          <AddPerson
            place={place}
            people={people.filter(
              ({ id, isOwner }) =>
                !isOwner &&
                !access.people.some(({ personId }) => personId === id),
            )}
          />
          {!me.mayInvite ? (
            <p className="text-xs text-subtle-foreground">
              Only the owner and Admins of this bb can invite someone new.
            </p>
          ) : me.sharing === "needs-sign-in" ? (
            <NeedsSignIn />
          ) : (
            <InviteForm
              place={place}
              machines={access.machinesToGive}
              here={access.machines}
            />
          )}
          <p className="text-xs text-subtle-foreground">
            {access.place.level === "thread" && access.threadCount > 1
              ? `The ${access.threadCount - 1} threads under it come along. `
              : null}
            Editors and Admins make agents run commands
            {machines.length === 0 ? "" : ` on ${machines.join(", ")}`}, with
            everything that machine can reach. Give those roles only to people
            you trust.
          </p>
          {access.mayBePrivate ? (
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-sm">Private</span>
                <span className="block text-xs text-subtle-foreground">
                  Only the people you add here can see {word}.
                </span>
              </span>
              <Switch
                checked={access.private}
                disabled={busy}
                aria-label={`Make ${word} private`}
                onCheckedChange={(next) =>
                  void change(() =>
                    sharing.setPrivate({ ...place, private: next }),
                  )
                }
              />
            </label>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
