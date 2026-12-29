import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import { useState, type ReactNode } from "react";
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
  type Role,
} from "../people";
import { InviteForm } from "./InviteForm";
import { MachineList, WHOEVER_JOINS } from "./MachineList";
import { PersonMark } from "./PersonMark";
import { RoleMenu, roleLabel } from "./RoleMenu";

type Entry = Access["people"][number];

const FROM: Record<Entry["from"], string | null> = {
  here: null,
  owner: null,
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
        variant="ghost"
        className="px-2 font-normal text-subtle-foreground"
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
  before,
}: {
  place: Place;
  people: readonly Person[];
  before(role: Role): Promise<unknown>;
}) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  if (people.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2 px-2 font-normal text-subtle-foreground"
          disabled={busy}
        >
          <Icon name="Plus" className="size-3.5" />
          Add someone who is here
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {people.map((person) => (
          <DropdownMenuItem
            key={person.id}
            onSelect={() =>
              void change(async () => {
                await before("editor");
                await sharing.setRole({
                  ...place,
                  personId: person.id,
                  role: "editor",
                });
              })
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

const placeWord = (level: Access["place"]["level"]) =>
  level === "server" ? "this bb" : `this ${level}`;

export function PlacePanel({ place }: { place: Place }) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const me = useMe();
  const [draft, setDraft] = useState<{ name: string; role: Role }>();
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
  const machines = access.machines.map(({ name }) => name);
  const { threadMachines } = access;
  const covered = access.threadCount - 1;
  const writes = ({ role }: { role: Role }) => role !== "viewer";
  const joining = [
    ...access.invites.filter(writes).map(({ note }) => note || WHOEVER_JOINS),
    ...(draft !== undefined && draft.name !== "" && writes(draft)
      ? [draft.name]
      : []),
  ];
  const writers = [
    ...access.people
      .filter((entry) => writes(entry) && entry.from !== "owner")
      .flatMap(({ personId }) =>
        personId === me.person?.id
          ? ["You"]
          : people.filter(({ id }) => id === personId).map(({ name }) => name),
      ),
    ...joining,
  ];
  const keepMachines = async (role: Role) => {
    if (
      threadMachines === null ||
      threadMachines.suggested.length === 0 ||
      place.threadId === undefined ||
      !writes({ role })
    )
      return;
    await sharing.setMachines({
      threadId: place.threadId,
      hostIds: threadMachines.suggested.map(({ id }) => id),
    });
  };
  return (
    <div className="space-y-4">
      {access.private ? (
        <p className="text-xs text-subtle-foreground" role="note">
          Private: roles from {word === "this thread" ? "the project" : "bb"}{" "}
          don&apos;t count here. Admins of this bb still see it.
        </p>
      ) : null}
      {!mayChange ? null : !me.mayInvite ? (
        <p className="text-xs text-subtle-foreground">
          Only the owner and Admins of this bb can invite someone new.
        </p>
      ) : me.sharing === "needs-sign-in" ? (
        <NeedsSignIn />
      ) : (
        <InviteForm
          place={place}
          onDraft={setDraft}
          beforeInvite={keepMachines}
        />
      )}
      <div>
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
                {mayChange && !isFixed(entry) ? (
                  <RoleMenu
                    role={entry.role}
                    label={`Role of ${person.name}`}
                    disabled={busy}
                    onChoose={(role) =>
                      void change(() =>
                        sharing.setRole({
                          ...place,
                          personId: person.id,
                          role,
                        }),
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
                  <span className="shrink-0 px-2 text-xs text-subtle-foreground">
                    {entry.from === "owner" ? "Owner" : roleLabel(entry.role)}
                  </span>
                )}
              </PersonRow>
            );
          })}
          {access.invites.map((invite) => (
            <InviteRow
              key={invite.id}
              invite={invite}
              detail={`${roleLabel(invite.role)}, not used yet`}
            />
          ))}
        </ul>
        {mayChange ? (
          <AddPerson
            place={place}
            before={keepMachines}
            people={people.filter(
              ({ id, isOwner }) =>
                !isOwner &&
                !access.people.some(({ personId }) => personId === id),
            )}
          />
        ) : null}
      </div>
      {threadMachines === null || place.threadId === undefined ? (
        mayChange ? (
          <p className="text-xs text-subtle-foreground">
            Editors and Admins make agents run commands
            {machines.length === 0 ? "" : ` on ${machines.join(", ")}`}, with
            everything that machine can reach. Give those roles only to people
            you trust.
          </p>
        ) : null
      ) : (
        <MachineList
          threadId={place.threadId}
          machines={threadMachines}
          here={access.machines}
          mayChange={mayChange}
          names={writers}
          joining={joining.length > 0}
          viewers={access.people.some(({ role }) => role === "viewer")}
        />
      )}
      {mayChange ? (
        <>
          {access.place.level === "thread" && covered > 0 ? (
            <p className="text-xs text-subtle-foreground">
              All of this also counts for the{" "}
              {covered === 1 ? "thread" : `${covered} threads`} under it.
            </p>
          ) : null}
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
