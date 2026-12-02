/**
 * Do Code's own: where an invitation's link lands. It says what the person is joining (the
 * team, who asked them, as what) and lets them accept or decline. A link that is unknown,
 * expired, withdrawn or answered already is all one thing to the server, "no longer good",
 * and the page says so plainly.
 */
import { useState } from "react";

import { DO_CODE_APP_NAME } from "../../doCode";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Spinner } from "@astryxdesign/core/Spinner";
import { StandalonePage, StandalonePageHeader } from "~/components/common/StandalonePage";
import { api, errorMessage, useApiQuery } from "./api";
import { useWorkspacesStore, type Person } from "./workspaces";

/** `InvitationPreview` in `packages/protocol/src/workspace.ts`. */
interface InvitationPreview {
  readonly id: string;
  readonly workspace: { readonly id: string; readonly name: string; readonly color: string };
  readonly invitedBy: Person;
  readonly note: string | null;
  readonly role: "admin" | "member";
  /** Who is in the team already. */
  readonly members: ReadonlyArray<Person>;
  /** How many threads they would share. */
  readonly threads: number;
  readonly expiresAt: number;
}

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

function InvitationHeading({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return <StandalonePageHeader eyebrow={DO_CODE_APP_NAME} title={title} description={children} />;
}

const openApp = () => window.location.assign("/");

export function InvitationPage({ invitationKey }: { readonly invitationKey: string }) {
  const key = encodeURIComponent(invitationKey);
  const invitation = useApiQuery(`invitation:${invitationKey}`, (signal) =>
    api.get<InvitationPreview>(`/workspaces/invitation/${key}`, { signal }),
  );
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  const accept = async () => {
    setBusy("accept");
    setError(null);
    try {
      const joined = await api.post<{ workspaceId: string }>(
        `/workspaces/invitation/${key}/accept`,
      );
      // The People page of the team they joined, on a full load so every list has it.
      useWorkspacesStore.getState().select(joined.workspaceId);
      window.location.assign("/settings/people");
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  const decline = async () => {
    setBusy("decline");
    setError(null);
    try {
      // By the link's key, as accepting is: whoever holds the link may answer it.
      await api.post(`/workspaces/invitation/${key}/decline`);
      setDeclined(true);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(null);
  };

  const preview = invitation.data;

  if (declined) {
    return (
      <StandalonePage tone="brand">
        <InvitationHeading title="Invitation declined">
          You did not join {preview?.workspace.name ?? "the team"}. Whoever invited you can send a
          new invitation.
        </InvitationHeading>
        <div className="mt-6">
          <Button label={`Open ${DO_CODE_APP_NAME}`} variant="primary" onClick={openApp} />
        </div>
      </StandalonePage>
    );
  }

  if (preview === undefined) {
    if (invitation.error === null) {
      return (
        <StandalonePage tone="brand">
          <Spinner size="md" label="Reading the invitation" />
        </StandalonePage>
      );
    }
    const gone = invitation.error.status === 404;
    return (
      <StandalonePage tone="brand">
        <InvitationHeading
          title={gone ? "This invitation is no longer good" : "Could not read the invitation"}
        >
          {gone
            ? "The link is wrong, it expired, it was withdrawn, or it was answered already. Ask whoever invited you for a new one."
            : invitation.error.message}
        </InvitationHeading>
        <div className="mt-6 flex flex-wrap gap-2">
          {gone ? null : (
            <Button
              label="Try again"
              variant="secondary"
              onClick={() => void invitation.reload()}
            />
          )}
          <Button label={`Open ${DO_CODE_APP_NAME}`} variant="primary" onClick={openApp} />
        </div>
      </StandalonePage>
    );
  }

  const role = preview.role === "admin" ? "an admin" : "a member";
  return (
    <StandalonePage tone="brand">
      <InvitationHeading title={`Join ${preview.workspace.name}`}>
        {preview.invitedBy.name} invited you to the team {preview.workspace.name} as {role}.
      </InvitationHeading>

      {preview.note !== null && preview.note !== "" ? (
        <blockquote className="mt-4 border-l-2 border-border pl-3 text-sm leading-relaxed">
          {preview.note}
        </blockquote>
      ) : null}

      <dl className="mt-6 divide-y divide-border rounded-lg border border-border text-sm">
        <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
          <dt className="text-muted-foreground">Team</dt>
          <dd className="truncate font-medium">{preview.workspace.name}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
          <dt className="text-muted-foreground">Invited by</dt>
          <dd className="truncate font-medium">{preview.invitedBy.name}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
          <dt className="text-muted-foreground">Your role</dt>
          <dd className="font-medium">{preview.role === "admin" ? "Admin" : "Member"}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
          <dt className="text-muted-foreground">In it now</dt>
          <dd className="truncate font-medium">
            {counted(preview.members.length, "person", "people")},{" "}
            {counted(preview.threads, "thread", "threads")}
          </dd>
        </div>
      </dl>

      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
        {preview.role === "admin"
          ? "As an admin you can read and write in the team's threads, except private ones, and invite and remove people."
          : "As a member you can read and write in the team's threads, except private ones."}
      </p>

      {error !== null ? (
        <Banner className="mt-4" status="error" role="alert" title={error} />
      ) : null}

      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button
          label="Decline"
          variant="secondary"
          isDisabled={busy !== null}
          isLoading={busy === "decline"}
          onClick={() => void decline()}
        />
        <Button
          label={busy === "accept" ? "Joining" : "Accept invitation"}
          variant="primary"
          isDisabled={busy !== null && busy !== "accept"}
          isLoading={busy === "accept"}
          onClick={() => void accept()}
        />
      </div>
    </StandalonePage>
  );
}
