import { Device, System } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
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

const BOX =
  "flex items-center gap-1 rounded-md border border-input p-1 focus-within:border-ring";
const FIELD =
  "h-7 min-w-0 flex-1 border-0 bg-transparent px-2 shadow-none focus-visible:ring-0";

export function InviteForm({
  place,
  onDraft,
  beforeInvite,
}: {
  place: Place;
  onDraft?(draft: { name: string; role: Role }): void;
  beforeInvite?(role: Role): Promise<unknown>;
}) {
  const device = useService(Device);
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

  const draft = (name: string, next: Role) => {
    setNote(name);
    setRole(next);
    onDraft?.({ name: name.trim(), role: next });
  };

  const make = async (event: FormEvent) => {
    event.preventDefault();
    const created = await change(async () => {
      await beforeInvite?.(role);
      return sharing.createInvite({
        ...place,
        role,
        ...(note.trim() === "" ? {} : { note: note.trim() }),
      });
    });
    if (created === undefined) return;
    setCopied(false);
    draft("", role);
    setMade({
      link: `${address ?? window.location.origin}${created.path}`,
      note: created.invite.note,
      ends: created.invite.expiresAt,
    });
  };

  if (made !== null)
    return (
      <div className="space-y-2">
        <div className={BOX}>
          <Input
            readOnly
            className={cn(FIELD, "font-mono text-xs")}
            aria-label="Invite link"
            value={made.link}
            onFocus={(event) => event.target.select()}
          />
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            onClick={() =>
              void device
                .copyToClipboard({ text: made.link })
                .then(() => setCopied(true))
            }
          >
            <Icon name={copied ? "Check" : "Copy"} className="size-3.5" />
            {copied ? "Copied" : "Copy link"}
          </Button>
        </div>
        <p className="text-xs text-subtle-foreground">
          Send it to {made.note === "" ? "one person" : made.note}. It works
          once, until {day(made.ends)}. bb doesn&apos;t show it again.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => setMade(null)}
          >
            Invite someone else
          </button>
        </p>
        {address === null ? (
          <p className="text-xs text-warning" role="note">
            This address works only on this computer. Open bb on an address that
            the other person can reach, then make the link there. You can turn
            one on under Settings → Machines.
          </p>
        ) : null}
      </div>
    );

  return (
    <div className="space-y-2">
      <form onSubmit={(event) => void make(event)} className={BOX}>
        <Input
          className={FIELD}
          aria-label="Who the invite is for"
          placeholder="Invite by name"
          maxLength={80}
          value={note}
          onChange={(event) => draft(event.target.value, role)}
        />
        <RoleMenu
          role={role}
          label="Role of the invite"
          onChoose={(next) => draft(note, next)}
        />
        <Button type="submit" size="sm" className="shrink-0" disabled={busy}>
          Create link
        </Button>
      </form>
      {me?.isOwner && me.name === "Owner" ? (
        <p className="text-xs text-subtle-foreground">
          The invite says it is from “Owner”. You can set your name under
          Settings → People.
        </p>
      ) : null}
    </div>
  );
}
