import { System } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { copyToClipboard } from "@get-bb/plugin/experimental-ui";
import { Sharing } from "@get-bb/plugin/experimental";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { useLive } from "../live";
import { useChange, useMe, type Place, type Role } from "../people";
import { RoleMenu } from "./RoleMenu";

function isOwnComputer(origin: string): boolean {
  const { hostname } = new URL(origin);
  return (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  );
}

/** The address that other people can open: the one you use, or the server's. */
function useAddress(): string | null {
  const system = useService(System);
  const { value } = useLive("config", () => system.config());
  const { origin } = window.location;
  if (!isOwnComputer(origin)) return origin;
  if (value === undefined || isOwnComputer(value.serverUrl)) return null;
  return new URL(value.serverUrl).origin;
}

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

export function InviteForm({ place }: { place: Place }) {
  const sharing = useService(Sharing);
  const address = useAddress();
  const [note, setNote] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [made, setMade] = useState<{
    link: string;
    note: string;
    ends: number;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, change } = useChange();
  const me = useMe()?.person;

  const make = async (event: FormEvent) => {
    event.preventDefault();
    const created = await change(() =>
      sharing.createInvite({
        ...place,
        role,
        ...(note.trim() === "" ? {} : { note: note.trim() }),
      }),
    );
    if (created === undefined) return;
    setCopied(false);
    setNote("");
    setMade({
      link: `${address ?? window.location.origin}${created.path}`,
      note: created.invite.note,
      ends: created.invite.expiresAt,
    });
  };

  return (
    <div className="space-y-2">
      <form
        onSubmit={(event) => void make(event)}
        className="flex flex-wrap items-center gap-2"
      >
        <Input
          className="h-8 min-w-32 flex-1"
          aria-label="Who the invite is for"
          placeholder="Who is it for?"
          maxLength={80}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <RoleMenu role={role} label="Role of the invite" onChoose={setRole} />
        <Button type="submit" size="sm" disabled={busy}>
          Make invite link
        </Button>
      </form>
      {me?.isOwner && me.name === "Owner" ? (
        <p className="text-xs text-subtle-foreground">
          The invite says it is from “Owner”. You can set your name under
          Settings → People.
        </p>
      ) : null}
      {made === null ? null : (
        <div className="space-y-1.5 rounded-md border border-border bg-surface-recessed/50 p-3">
          <div className="flex items-center gap-2">
            <Input
              readOnly
              className="h-8 min-w-0 flex-1 font-mono text-xs"
              aria-label="Invite link"
              value={made.link}
              onFocus={(event) => event.target.select()}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void copyToClipboard({ text: made.link }).then(() =>
                  setCopied(true),
                )
              }
            >
              <Icon name={copied ? "Check" : "Copy"} className="size-3.5" />
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="text-xs text-subtle-foreground">
            Send it to {made.note === "" ? "one person" : made.note}. It works
            once, until {day(made.ends)}. bb doesn&apos;t show it again.
          </p>
          {address === null ? (
            <p className="text-xs text-warning" role="note">
              This address works only on this computer. Open bb on an address
              that the other person can reach, then make the link there. You can
              turn one on under Settings → Machines.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
