import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/ui/settings-section";
import { useLive } from "../live";
import type { LogEntry } from "../people";
import { roleLabel } from "./RoleMenu";

const PAGE = 20;

export function describeChange(entry: LogEntry): string {
  const { action, detail, place, role } = entry;
  const actor = entry.actor?.name ?? "bb";
  const subject = entry.subject?.name ?? "someone";
  const where =
    place === null || place.level === "server"
      ? "this bb"
      : place.title || `a ${place.level}`;
  const as = role === null ? "" : ` as ${roleLabel(role)}`;
  switch (action) {
    case "invite-created":
      return `${actor} made an invite to ${where}${as}`;
    case "invite-revoked":
      return `${actor} withdrew an invite to ${where}`;
    case "person-joined":
      return `${subject} joined ${where}${as}`;
    case "role-given":
      return role === null
        ? `${actor} gave ${subject} a role in ${where}`
        : `${actor} made ${subject} ${roleLabel(role)} of ${where}`;
    case "role-removed":
      return `${actor} removed ${subject} from ${where}`;
    case "thread-machines":
      return `${actor} chose the machines for ${subject} in ${detail ?? "a thread"}`;
    case "person-removed":
      return `${actor} removed ${subject} from this bb`;
    case "made-private":
      return `${actor} made ${where} private`;
    case "made-shared":
      return `${actor} made ${where} open to the people of its project`;
    case "machine-shared":
      return `${actor} shared the machine ${detail ?? ""}`;
    case "machine-unshared":
      return `${actor} stopped sharing the machine ${detail ?? ""}`;
    case "plugin-audience":
      return `${actor} chose who can use a plugin (${detail ?? ""})`;
  }
}

export function AccessLog() {
  const sharing = useService(Sharing);
  const [limit, setLimit] = useState(PAGE);
  const { value } = useLive(`log:${limit}`, () => sharing.log({ limit }));
  return (
    <SettingsSection
      title="Changes"
      description="Who gave access to whom, newest first."
    >
      {value === undefined ? (
        <p className="text-sm text-subtle-foreground" role="status">
          Loading…
        </p>
      ) : value.entries.length === 0 ? (
        <p className="text-sm text-subtle-foreground">Nothing yet.</p>
      ) : (
        <ol className="space-y-1.5 text-sm">
          {value.entries.map((entry) => (
            <li key={entry.id} className="flex justify-between gap-4">
              <span className="min-w-0">{describeChange(entry)}</span>
              <time
                className="shrink-0 text-xs text-subtle-foreground"
                dateTime={new Date(entry.at).toISOString()}
              >
                {new Date(entry.at).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </time>
            </li>
          ))}
        </ol>
      )}
      {value?.nextBefore == null || limit >= 200 ? null : (
        <Button
          size="sm"
          variant="outline"
          className="mt-3"
          onClick={() => setLimit(Math.min(200, limit * 3))}
        >
          Show more
        </Button>
      )}
    </SettingsSection>
  );
}
