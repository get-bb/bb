/**
 * Do Code's own: the links of invitations that were just sent or renewed. The server gives
 * a link back once and does not keep it, so where no email went out the link is shown here
 * for the sender to pass on, until they say they are done.
 */
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { CheckIcon, CopyIcon } from "~/lib/icons";
import { useState } from "react";

import { toastManager } from "~/toasts";

/** `SentInvitation` in `packages/protocol/src/workspace.ts`, as far as this needs it. */
export interface PeopleSentInvitation {
  readonly id: string;
  readonly email: string | null;
  readonly githubLogin: string | null;
  readonly link: string;
  /** Whether an email went out. False for a GitHub username, and where no mail is set up. */
  readonly emailed: boolean;
}

const nameOf = (invitation: PeopleSentInvitation): string =>
  invitation.email ?? (invitation.githubLogin !== null ? `@${invitation.githubLogin}` : "them");

export function PeopleInvitationLinks({
  sent,
  onDone,
}: {
  readonly sent: ReadonlyArray<PeopleSentInvitation>;
  readonly onDone: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  if (sent.length === 0) return null;
  const emailed = sent.filter((invitation) => invitation.emailed);
  const toPassOn = sent.filter((invitation) => !invitation.emailed);

  const copy = async (invitation: PeopleSentInvitation) => {
    try {
      await navigator.clipboard.writeText(invitation.link);
      setCopied(invitation.id);
    } catch {
      toastManager.add({
        type: "error",
        title: "Could not copy the link",
        description: "Select the link and copy it yourself.",
      });
    }
  };

  return (
    <div
      role="group"
      aria-label="Invitation links"
      className="space-y-2.5 bg-muted/40 px-3 py-3 sm:px-4"
    >
      {emailed.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          An email with the link went to {emailed.map(nameOf).join(", ")}.
        </p>
      ) : null}
      {toPassOn.length > 0 ? (
        <>
          <p className="text-sm leading-relaxed">
            No email was sent. Copy {toPassOn.length === 1 ? "the link" : "each link"} and send it
            yourself.{" "}
            <span className="text-muted-foreground">
              A link is shown once: after this, renew the invitation to get a new one.
            </span>
          </p>
          {toPassOn.map((invitation) => (
            <div key={invitation.id} className="space-y-1">
              <p className="truncate text-xs text-muted-foreground">{nameOf(invitation)}</p>
              <div className="flex items-center gap-2">
                <TextInput
                  isReadOnly
                  size="sm"
                  containerClassName="min-w-0 flex-1"
                  controlClassName="font-mono"
                  label={`Invitation link for ${nameOf(invitation)}`}
                  isLabelHidden
                  value={invitation.link}
                  onFocus={(event) => (event.currentTarget as HTMLInputElement).select()}
                />
                <Button
                  size="sm"
                  label={`Copy the invitation link for ${nameOf(invitation)}`}
                  icon={
                    copied === invitation.id ? (
                      <CheckIcon className="size-4" />
                    ) : (
                      <CopyIcon className="size-4" />
                    )
                  }
                  onClick={() => void copy(invitation)}
                >
                  {copied === invitation.id ? "Copied" : "Copy link"}
                </Button>
              </div>
            </div>
          ))}
        </>
      ) : null}
      <div className="flex justify-end">
        <Button size="sm" variant="primary" label="Done" onClick={onDone} />
      </div>
    </div>
  );
}
