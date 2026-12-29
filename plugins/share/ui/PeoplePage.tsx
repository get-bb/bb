import { Projects } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/experimental";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  SettingsRow,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { Switch } from "@/components/ui/switch";
import { openShare } from "../dialog";
import { useLive } from "../live";
import { useChange, useMe, type Me, type Person } from "../people";
import { AccessLog } from "./AccessLog";
import { InviteForm } from "./InviteForm";
import { InviteRow, keyOf, NeedsSignIn, PersonRow } from "./PlacePanel";
import { LimitMenu } from "./LimitMenu";
import { RoleMenu, roleLabel } from "./RoleMenu";

const PERSONAL_PROJECT = "proj_personal";

function YourName({ me }: { me: Person }) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const [name, setName] = useState(me.name);
  const next = name.trim();
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (next !== "" && next !== me.name)
      void change(() => sharing.rename({ personId: me.id, name: next }));
  };
  return (
    <SettingsSection title="You">
      <SettingsWithControl
        label="Your name"
        description="Other people see it at your messages, and agents get it too."
      >
        <form onSubmit={save} className="flex gap-2">
          <Input
            className="h-8 w-44"
            aria-label="Your name"
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={busy || next === "" || next === me.name}
          >
            Save
          </Button>
        </form>
      </SettingsWithControl>
    </SettingsSection>
  );
}

function RemovePerson({
  person,
  onClose,
}: {
  person: Person;
  onClose(): void;
}) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>Remove {person.name}?</DialogTitle>
        <DialogDescription>
          They are signed out everywhere, and their own machines stop being
          shared. Their threads and messages stay, with their name.
        </DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() =>
              void change(() => sharing.remove({ personId: person.id })).then(
                onClose,
              )
            }
          >
            Remove
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Everyone({ me }: { me: Me }) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const [leaving, setLeaving] = useState<Person | null>(null);
  const { value: everyone } = useLive("everyone", () => sharing.list());
  const { value: access } = useLive(me.mayInvite ? keyOf({}) : null, () =>
    sharing.access({}),
  );
  const { value: open } = useLive(me.mayInvite ? "invites" : null, () =>
    sharing.listInvites(),
  );
  return (
    <SettingsSection
      title="People"
      description={
        me.mayInvite
          ? "A role here counts in every project and thread that isn't private."
          : undefined
      }
      bodyClassName="space-y-4"
    >
      <ul aria-label="Everyone who uses this bb">
        {(everyone?.people ?? [])
          .filter(({ removedAt }) => removedAt === null)
          .map((person) => {
            const role =
              access?.people.find(({ personId }) => personId === person.id)
                ?.role ?? null;
            return (
              <PersonRow
                key={person.id}
                person={person}
                detail={person.isOwner ? "Owner of this bb" : null}
              >
                {!me.mayInvite || person.isOwner ? null : (
                  <RoleMenu
                    role={role}
                    none="Only what is shared"
                    label={`Role of ${person.name}`}
                    disabled={busy || access === undefined}
                    onChoose={(next) =>
                      void change(() =>
                        sharing.setRole({ personId: person.id, role: next }),
                      )
                    }
                    onRemove={
                      role === null
                        ? undefined
                        : {
                            label: "Only what is shared with them",
                            run: () =>
                              void change(() =>
                                sharing.setRole({
                                  personId: person.id,
                                  role: null,
                                }),
                              ),
                          }
                    }
                  />
                )}
                {!me.mayInvite || person.isOwner ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Remove ${person.name}`}
                    onClick={() => setLeaving(person)}
                  >
                    Remove
                  </Button>
                )}
              </PersonRow>
            );
          })}
        {open?.invites.map((invite) => (
          <InviteRow
            key={invite.id}
            invite={invite}
            detail={`${roleLabel(invite.role)} of ${invite.place.level === "server" ? "this bb" : invite.place.title}, not used yet`}
          />
        ))}
      </ul>
      {!me.mayInvite ? null : me.sharing === "needs-sign-in" ? (
        <NeedsSignIn />
      ) : (
        <InviteForm place={{}} />
      )}
      {leaving === null ? null : (
        <RemovePerson person={leaving} onClose={() => setLeaving(null)} />
      )}
    </SettingsSection>
  );
}

function SharedProjects() {
  const projects = useService(Projects);
  const { value } = useLive("projects", () => projects.list());
  const shown = (value ?? []).filter(({ id }) => id !== PERSONAL_PROJECT);
  if (shown.length === 0) return null;
  return (
    <SettingsSection
      title="Projects"
      description="Someone with a role in a project has it in its threads too."
    >
      <SettingsRowList>
        {shown.map(({ id, name }) => (
          <SettingsRow key={id} className="justify-between">
            <span className="min-w-0 truncate">{name}</span>
            <Button
              size="sm"
              variant="outline"
              aria-label={`Share ${name}`}
              onClick={() => openShare({ projectId: id })}
            >
              Share
            </Button>
          </SettingsRow>
        ))}
      </SettingsRowList>
    </SettingsSection>
  );
}

function SharedThings() {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const [listed, setListed] = useState(false);
  const { value } = useLive("shared", () => sharing.shared());
  if (value === undefined) return null;
  return (
    <>
      {value.machines.length === 0 ? null : (
        <SettingsSection
          title="Machines"
          description="On a shared machine, Editors of a project can start threads and run commands. The limit is for agents in threads that other people write in. An Editor can still open a terminal there."
        >
          <SettingsRowList>
            {value.machines.map(
              ({ id, maxPermissionMode, mayChange, name, shared }) => (
                <SettingsRow key={id} className="justify-between">
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {shared ? (
                    <LimitMenu
                      limit={maxPermissionMode}
                      label={`Limit for other people on ${name}`}
                      disabled={busy || !mayChange}
                      onChoose={(limit) =>
                        void change(() =>
                          sharing.shareMachine({
                            hostId: id,
                            maxPermissionMode: limit,
                          }),
                        )
                      }
                    />
                  ) : null}
                  <Switch
                    checked={shared}
                    disabled={busy || !mayChange}
                    aria-label={`Share ${name}`}
                    onCheckedChange={(next) =>
                      void change(() =>
                        sharing.shareMachine({ hostId: id, shared: next }),
                      )
                    }
                  />
                </SettingsRow>
              ),
            )}
          </SettingsRowList>
        </SettingsSection>
      )}
      {value.plugins.length === 0 ? null : (
        <SettingsSection
          title="Plugins"
          description="Which plugins other people can use. A plugin that doesn't know about other people is yours alone until you turn it on."
          action={
            <Button
              size="sm"
              variant="outline"
              aria-expanded={listed}
              onClick={() => setListed(!listed)}
            >
              {listed ? "Hide plugins" : "Show plugins"}
            </Button>
          }
        >
          {listed ? null : (
            <p className="text-sm text-subtle-foreground">
              Other people can use{" "}
              {
                value.plugins.filter(({ audience }) => audience === "everyone")
                  .length
              }{" "}
              of {value.plugins.length}.
            </p>
          )}
          <SettingsRowList>
            {(listed ? value.plugins : []).map(({ audience, id, name }) => (
              <SettingsRow key={id} className="justify-between">
                <span className="min-w-0 truncate">{name}</span>
                <Switch
                  checked={audience === "everyone"}
                  disabled={busy}
                  aria-label={`Let other people use ${name}`}
                  onCheckedChange={(next) =>
                    void change(() =>
                      sharing.setPluginAudience({
                        pluginId: id,
                        audience: next ? "everyone" : "owner",
                      }),
                    )
                  }
                />
              </SettingsRow>
            ))}
          </SettingsRowList>
        </SettingsSection>
      )}
    </>
  );
}

export function PeoplePage() {
  const me = useMe();
  if (me === undefined)
    return (
      <p className="text-sm text-subtle-foreground" role="status">
        Loading…
      </p>
    );
  return (
    <div className="space-y-8">
      {me.person === null ? null : (
        <YourName key={me.person.name} me={me.person} />
      )}
      <Everyone me={me} />
      <SharedProjects />
      <SharedThings />
      {me.mayInvite ? <AccessLog /> : null}
    </div>
  );
}
