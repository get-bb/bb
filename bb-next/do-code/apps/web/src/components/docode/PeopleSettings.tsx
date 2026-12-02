/**
 * Do Code's own: who is in the chosen workspace. A team's members and their roles, the
 * invitations it has out, and the team itself (its name, leaving it, deleting it). The
 * personal workspace has only its owner, so the page offers to make a team instead.
 *
 * The rules are the server's (`packages/server/src/app/teams.ts`): an admin invites and
 * removes members, the owner alone changes roles, removes an admin and deletes the team, and
 * anyone but the owner can leave. What a person may not do is drawn disabled with the reason.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useRef, useState, type SubmitEvent } from "react";

import { TeamPageLink } from "./people/TeamPageLink";
import { toastManager } from "~/toasts";
import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsRow,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { Mark } from "./MachinesConfirm";
import {
  PeopleConfirmDialog,
  PeopleCreateTeamDialog,
  type PeopleConfirmation,
} from "./PeopleDialogs";
import { PeopleInvitationLinks, type PeopleSentInvitation } from "./PeopleInvitationLinks";
import type {
  DoCodeWorkspaces,
  Person,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceSummary,
} from "./workspaces";

type InviteRole = Exclude<WorkspaceRole, "owner">;

/** `Invitation` in `packages/protocol/src/workspace.ts`. */
interface Invitation {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string | null;
  readonly githubLogin: string | null;
  readonly role: InviteRole;
  readonly note: string | null;
  readonly invitedBy: Person;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** `InviteResult`: what was sent, and the entries that could not be invited, each with why. */
interface InviteResult {
  readonly invitations: ReadonlyArray<PeopleSentInvitation>;
  readonly problems: ReadonlyArray<{ readonly who: string; readonly error: string }>;
}

/** `InvitationPreview`: an invitation as the invited person sees it. */
interface InvitationForMe {
  readonly id: string;
  readonly workspace: { readonly id: string; readonly name: string };
  readonly invitedBy: Person;
  readonly role: InviteRole;
}

const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};
const OWNER_ONLY_ROLES = "Only the team's owner can change roles.";
const OWNER_ONLY_DELETE = "Only the team's owner can delete it.";
const OWNER_CANNOT_LEAVE = "Hand the team to someone else before you leave it.";

const invitedName = (invitation: Pick<Invitation, "email" | "githubLogin">): string =>
  invitation.email ?? (invitation.githubLogin !== null ? `@${invitation.githubLogin}` : "Someone");

const shortDate = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

const saved = (title: string) => toastManager.add({ type: "success", title });

export function PeopleSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) => <PeoplePage state={state} key={state.workspace?.id} />}
    </DoCodeSettingsPage>
  );
}

function PeoplePage({ state }: { readonly state: DoCodeWorkspaces }) {
  const { workspace, me, reload, select } = state;
  const [creating, setCreating] = useState(false);
  const [confirmation, setConfirmation] = useState<PeopleConfirmation | null>(null);
  // Someone accepting an invitation happens elsewhere: coming back to the page asks again.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void reload();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reload]);
  if (workspace === null || me === null) return null;

  return (
    <>
      <InvitationsForMe state={state} />
      {workspace.kind === "personal" ? (
        <SettingsSection title="People">
          <SettingsRow
            title="Only you"
            description="Your personal workspace has only you. Create a team to share threads with other people."
            control={
              <Button
                size="sm"
                variant="primary"
                label="Create a team"
                onClick={() => setCreating(true)}
              />
            }
          />
        </SettingsSection>
      ) : (
        <>
          <MembersSection state={state} team={workspace} ask={setConfirmation} />
          <InvitationsSection state={state} team={workspace} ask={setConfirmation} />
          <TeamSection state={state} team={workspace} ask={setConfirmation} />
          <SettingsSection title="Teams">
            <SettingsRow
              title="Team page"
              description={`What everyone in ${workspace.name} is working on.`}
              control={<TeamPageLink workspaceId={workspace.id} />}
            />
            <SettingsRow
              title="Another team"
              description="A team is a workspace of its own, with its own people and threads."
              control={<Button size="sm" label="Create a team" onClick={() => setCreating(true)} />}
            />
          </SettingsSection>
        </>
      )}
      <PeopleCreateTeamDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={async (team) => {
          await reload();
          select(team.id);
          saved(`Created ${team.name}`);
        }}
      />
      <PeopleConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} />
    </>
  );
}

/** Invitations addressed to the signed-in person, whichever workspace is chosen. */
function InvitationsForMe({ state }: { readonly state: DoCodeWorkspaces }) {
  const invitations = state.invitations as unknown as ReadonlyArray<InvitationForMe>;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (invitations.length === 0) return null;

  const answer = async (invitation: InvitationForMe, how: "accept" | "decline") => {
    setBusy(invitation.id);
    setError(null);
    try {
      await api.post(`/workspaces/invitation/${encodeURIComponent(invitation.id)}/${how}`);
      await state.reload();
      if (how === "accept") {
        state.select(invitation.workspace.id);
        saved(`Joined ${invitation.workspace.name}`);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(null);
  };

  return (
    <SettingsSection title="Invitations for you">
      <SettingsList>
        {invitations.map((invitation) => (
          <ListItem
            key={invitation.id}
            data-docode-invitation-for-me={invitation.workspace.name}
            label={invitation.workspace.name}
            description={`${invitation.invitedBy.name} invited you as ${
              invitation.role === "admin" ? "an admin" : "a member"
            }.`}
            endContent={
              <span className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  label={`Decline the invitation to ${invitation.workspace.name}`}
                  isDisabled={busy !== null}
                  onClick={() => void answer(invitation, "decline")}
                >
                  Decline
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  label={`Accept the invitation to ${invitation.workspace.name}`}
                  isDisabled={busy !== null}
                  onClick={() => void answer(invitation, "accept")}
                >
                  Accept
                </Button>
              </span>
            }
          />
        ))}
      </SettingsList>
      <SettingsError>{error}</SettingsError>
    </SettingsSection>
  );
}

interface TeamSectionProps {
  readonly state: DoCodeWorkspaces;
  readonly team: WorkspaceSummary;
  readonly ask: (confirmation: PeopleConfirmation) => void;
}

function PersonFace({ person }: { readonly person: Person }) {
  return (
    <Avatar
      size="sm"
      name={person.name.trim() || "?"}
      {...(person.image ? { src: person.image } : {})}
    />
  );
}

function MembersSection({ state, team, ask }: TeamSectionProps) {
  const { me, isAdmin, isOwner, reload } = state;
  const [error, setError] = useState<string | null>(null);

  const setRole = async (member: WorkspaceMember, role: WorkspaceRole) => {
    await api.patch(`/workspaces/${team.id}/members/${member.id}`, { role });
    await reload();
    saved(`${member.name} is now ${role === "member" ? "a member" : `an ${role}`}`);
  };

  const changeRole = (member: WorkspaceMember, role: WorkspaceRole) => {
    if (role === member.role) return;
    if (role === "owner") {
      // Handing the team on: the one who was the owner becomes an admin.
      ask({
        title: `Make ${member.name} the owner?`,
        description: `${team.name} can have one owner. You become an admin, and only ${member.name} can hand it back.`,
        confirm: "Make owner",
        run: () => setRole(member, "owner"),
      });
      return;
    }
    setError(null);
    setRole(member, role).catch((cause: unknown) => setError(errorMessage(cause)));
  };

  const remove = (member: WorkspaceMember) =>
    ask({
      title: `Remove ${member.name}?`,
      description: `${member.name} loses access to ${team.name} and its threads. You can invite them again.`,
      confirm: "Remove",
      run: async () => {
        await api.delete(`/workspaces/${team.id}/members/${member.id}`);
        await reload();
        saved(`Removed ${member.name}`);
      },
    });

  /** Why this person's Remove is disabled, or `null` where the signed-in person may. */
  const removeReason = (member: WorkspaceMember): string | null => {
    if (member.role === "owner") return "The team's owner cannot be removed.";
    if (!isAdmin) return state.adminOnlyReason;
    if (member.role === "admin" && !isOwner) return "Only the team's owner can remove an admin.";
    return null;
  };

  return (
    <SettingsSection title="Members">
      <SettingsList>
        {team.members.map((member) => {
          const mine = member.id === me?.id;
          const roleReason = !isOwner
            ? OWNER_ONLY_ROLES
            : mine
              ? "Hand the team to someone else to change your own role."
              : null;
          const cannotRemove = removeReason(member);
          return (
            <ListItem
              key={member.id}
              data-docode-member={member.email}
              startContent={<PersonFace person={member} />}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{member.name}</span>
                  {mine ? <Mark variant="neutral">You</Mark> : null}
                </span>
              }
              description={member.email}
              endContent={
                <span className="flex items-center gap-2">
                  <DisabledReason reason={roleReason}>
                    <Selector
                      presentation="adaptive"
                      size="sm"
                      variant="secondary"
                      width={112}
                      label={`Role of ${member.name}`}
                      isLabelHidden
                      value={member.role}
                      isDisabled={roleReason !== null}
                      options={[
                        { value: "owner", label: "Owner" },
                        { value: "admin", label: "Admin" },
                        { value: "member", label: "Member" },
                      ]}
                      onChange={(value) => {
                        if (value === "owner" || value === "admin" || value === "member") {
                          changeRole(member, value);
                        }
                      }}
                    />
                  </DisabledReason>
                  {mine ? (
                    // Leaving is in the Team section; the gap keeps the role column in line.
                    <span className="w-[4.5rem]" aria-hidden />
                  ) : (
                    <DisabledReason reason={cannotRemove}>
                      <Button
                        size="sm"
                        variant="ghost"
                        width={72}
                        label={`Remove ${member.name}`}
                        isDisabled={cannotRemove !== null}
                        onClick={() => remove(member)}
                      >
                        Remove
                      </Button>
                    </DisabledReason>
                  )}
                </span>
              }
            />
          );
        })}
      </SettingsList>
      <SettingsError>{error}</SettingsError>
    </SettingsSection>
  );
}

function InvitationsSection({ state, team, ask }: TeamSectionProps) {
  const { isAdmin, adminOnlyReason } = state;
  const pending = useApiQuery(`invitations:${team.id}`, (signal) =>
    api.get<{ invitations: Invitation[] }>(`/workspaces/${team.id}/invitations`, { signal }),
  );
  const [who, setWho] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<InviteResult["problems"]>([]);
  // The links come back once, with the invitation that was just sent or renewed.
  const [sent, setSent] = useState<ReadonlyArray<PeopleSentInvitation>>([]);

  const invite = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const entries = who
      .split(/[\s,;]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    if (entries.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      const result = await api.post<InviteResult>(`/workspaces/${team.id}/invitations`, {
        who: entries,
        role,
      });
      setSent(result.invitations);
      setProblems(result.problems);
      // What could not be invited stays in the field to be put right.
      setWho(result.problems.map((problem) => problem.who).join(", "));
      await pending.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const renew = async (invitation: Invitation) => {
    setError(null);
    try {
      const again = await api.post<PeopleSentInvitation>(
        `/workspaces/${team.id}/invitations/${invitation.id}/renew`,
      );
      setSent([again]);
      await pending.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const withdraw = (invitation: Invitation) =>
    ask({
      title: `Withdraw the invitation to ${invitedName(invitation)}?`,
      description: "The link they were sent stops working. You can invite them again.",
      confirm: "Withdraw",
      run: async () => {
        await api.delete(`/workspaces/${team.id}/invitations/${invitation.id}`);
        setSent((links) => links.filter((link) => link.id !== invitation.id));
        await pending.reload();
        saved("Invitation withdrawn");
      },
    });

  // The members' list is asked for again when the page is come back to: so is this one.
  const members = team.members.length;
  const reloadPending = pending.reload;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void reloadPending();
  }, [members, reloadPending]);

  const invitations = pending.data?.invitations ?? [];

  return (
    <SettingsSection title="Invitations">
      <form
        className="flex flex-wrap items-center gap-2 px-3 py-3 sm:px-4"
        onSubmit={(event) => void invite(event)}
      >
        <TextInput
          size="sm"
          containerClassName="min-w-48 flex-1"
          label="Email addresses or GitHub usernames"
          isLabelHidden
          placeholder="Email addresses or GitHub usernames (@name), separated by commas"
          value={who}
          isDisabled={!isAdmin}
          onChange={setWho}
        />
        <Selector
          presentation="adaptive"
          size="sm"
          width={112}
          label="Role to invite as"
          isLabelHidden
          value={role}
          isDisabled={!isAdmin}
          options={[
            { value: "member", label: "Member" },
            { value: "admin", label: "Admin" },
          ]}
          onChange={(value) => {
            if (value === "admin" || value === "member") setRole(value);
          }}
        />
        <DisabledReason reason={adminOnlyReason}>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            label="Invite"
            isLoading={busy}
            isDisabled={!isAdmin || who.trim() === ""}
          />
        </DisabledReason>
      </form>
      {problems.length > 0 ? (
        <ul
          role="alert"
          className="space-y-1 px-3 py-2 text-sm text-destructive-foreground sm:px-4"
        >
          {problems.map((problem) => (
            <li key={problem.who}>
              {problem.who}: {problem.error}
            </li>
          ))}
        </ul>
      ) : null}
      <SettingsError>{error ?? pending.error?.message}</SettingsError>
      <PeopleInvitationLinks sent={sent} onDone={() => setSent([])} />
      {pending.data === undefined ? (
        pending.error === null ? (
          <SettingsEmptyRow>Loading</SettingsEmptyRow>
        ) : null
      ) : invitations.length === 0 ? (
        <SettingsEmptyRow>Nobody is waiting on an invitation.</SettingsEmptyRow>
      ) : (
        <SettingsList>
          {invitations.map((invitation) => (
            <ListItem
              key={invitation.id}
              data-docode-invitation={invitedName(invitation)}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{invitedName(invitation)}</span>
                  <Mark variant="neutral">{ROLE_LABELS[invitation.role]}</Mark>
                </span>
              }
              description={`Invited by ${invitation.invitedBy.name} · the link works until ${shortDate(
                invitation.expiresAt,
              )}`}
              endContent={
                <DisabledReason reason={adminOnlyReason}>
                  <MoreMenu
                    size="sm"
                    alignment="end"
                    label={`More actions for the invitation to ${invitedName(invitation)}`}
                    isDisabled={!isAdmin}
                    items={[
                      { label: "Renew", onClick: () => void renew(invitation) },
                      {
                        label: "Withdraw",
                        variant: "destructive",
                        onClick: () => withdraw(invitation),
                      },
                    ]}
                  />
                </DisabledReason>
              }
            />
          ))}
        </SettingsList>
      )}
    </SettingsSection>
  );
}

function TeamSection({ state, team, ask }: TeamSectionProps) {
  const { me, isAdmin, isOwner, adminOnlyReason, reload } = state;
  const [name, setName] = useState(team.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(team.name), [team.name]);
  const changed = name.trim() !== "" && name.trim() !== team.name;

  const rename = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/workspaces/${team.id}`, { name: name.trim() });
      await reload();
      saved("Team renamed");
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const leave = () =>
    ask({
      title: `Leave ${team.name}?`,
      description: "You lose access to its threads. To come back, someone has to invite you again.",
      confirm: "Leave team",
      run: async () => {
        if (me === null) return;
        // Leaving is removing oneself: `workspaces.removeMember` with one's own id.
        await api.delete(`/workspaces/${team.id}/members/${me.id}`);
        await reload();
        saved(`You left ${team.name}`);
      },
    });

  const remove = () =>
    ask({
      title: `Delete ${team.name}?`,
      description:
        "The team is deleted for everyone in it, with its invitations. Its threads have to be deleted first.",
      confirm: "Delete team",
      run: async () => {
        await api.delete(`/workspaces/${team.id}`);
        await reload();
        saved(`Deleted ${team.name}`);
      },
    });

  return (
    <SettingsSection title="Team">
      <SettingsRow
        title="Name"
        description="What the team is called in the workspace picker and in its invitations."
        control={
          <form className="flex items-center gap-2" onSubmit={(event) => void rename(event)}>
            <DisabledReason reason={adminOnlyReason}>
              <TextInput
                size="sm"
                width={192}
                label="Team name"
                isLabelHidden
                value={name}
                isDisabled={!isAdmin}
                onChange={(value) => setName(value.slice(0, 60))}
              />
            </DisabledReason>
            <Button
              type="submit"
              size="sm"
              label="Rename"
              isLoading={busy}
              isDisabled={!isAdmin || !changed}
            />
          </form>
        }
      />
      <SettingsRow
        title="Leave team"
        description={
          isOwner
            ? "A team always has its owner. Make someone else the owner under Members to leave."
            : "You lose access to this team's threads."
        }
        control={
          <DisabledReason reason={isOwner ? OWNER_CANNOT_LEAVE : null}>
            <Button size="sm" label="Leave team" isDisabled={isOwner} onClick={leave} />
          </DisabledReason>
        }
      />
      <SettingsRow
        title="Delete team"
        description="Deletes the team for everyone in it. Its threads have to be deleted first."
        control={
          <DisabledReason reason={isOwner ? null : OWNER_ONLY_DELETE}>
            <Button
              size="sm"
              variant="destructive"
              label="Delete team"
              isDisabled={!isOwner}
              onClick={remove}
            />
          </DisabledReason>
        }
      />
      <SettingsError>{error}</SettingsError>
    </SettingsSection>
  );
}
