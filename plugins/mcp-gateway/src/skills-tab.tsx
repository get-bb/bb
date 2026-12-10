import { useEffect, useState } from "react";
import {
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  SettingsList,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type SkillList = StandardSchemaV1InferOutput<Contract["skills.list"]["output"]>;
type Skill = SkillList["skills"][number];

const STATE_TEXT: Record<Skill["state"], string> = {
  approved: "Approved",
  changed: "Changed since you approved it: asks again",
  not_approved: "Asks before it loads",
  dynamic: "Asks every time: its content is not fixed",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string | null): string | null {
  if (text === null) return null;
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line === "" ? null : line;
}

function SkillRow({
  skill,
  pending,
  onRevoke,
}: {
  skill: Skill;
  pending: boolean;
  onRevoke(): void;
}) {
  const line = firstLine(skill.description);
  const revocable =
    skill.approvedAt !== null &&
    (skill.state === "approved" || skill.state === "changed");
  return (
    <div
      role="listitem"
      className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-sm text-foreground">
          {skill.name}
        </p>
        {line === null ? null : (
          <p
            className="truncate text-xs text-muted-foreground"
            title={skill.description ?? undefined}
          >
            {line}
          </p>
        )}
        <p className="truncate text-xs text-muted-foreground">
          {skill.served
            ? STATE_TEXT[skill.state]
            : "Approved, no longer served"}
        </p>
      </div>
      {revocable ? (
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Revoke the approval of ${skill.name}`}
          onClick={onRevoke}
        >
          Revoke
        </Button>
      ) : null}
    </div>
  );
}

export function SkillsTab({ connectionId }: { connectionId: string }) {
  const rpc = useRpc<Contract>();
  const [listing, setListing] = useState<SkillList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    rpc
      .call("skills.list", { connection: connectionId })
      .then((result) => {
        if (current) setListing(result);
      })
      .catch((loadError: unknown) => {
        if (current) setError(errorMessage(loadError));
      });
    return () => {
      current = false;
    };
  }, [rpc, connectionId]);

  const revoke = async (skill: Skill): Promise<void> => {
    setPending(skill.uri);
    setError(null);
    try {
      await rpc.call("skills.revoke", {
        connection: connectionId,
        uri: skill.uri,
      });
      setListing((current) =>
        current === null
          ? null
          : {
              ...current,
              skills: current.skills.flatMap((candidate) =>
                candidate.uri !== skill.uri
                  ? [candidate]
                  : candidate.served
                    ? [
                        {
                          ...candidate,
                          state: "not_approved" as const,
                          approvedAt: null,
                        },
                      ]
                    : [],
              ),
            },
      );
    } catch (revokeError) {
      setError(errorMessage(revokeError));
    } finally {
      setPending(null);
    }
  };

  if (listing === null) {
    return (
      <SettingsList label="Skills">
        <SettingsListMessage tone={error === null ? "muted" : "error"}>
          {error ?? "Loading the skills…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }
  if (listing.skills.length === 0) {
    return (
      <SettingsList label="Skills">
        <SettingsListMessage tone={listing.error === null ? "muted" : "error"}>
          {listing.error ?? "This server offers no skills."}
        </SettingsListMessage>
      </SettingsList>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <SettingsList label="Skills">
        {listing.skills.map((skill) => (
          <SkillRow
            key={skill.uri}
            skill={skill}
            pending={pending === skill.uri}
            onRevoke={() => void revoke(skill)}
          />
        ))}
      </SettingsList>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        An agent loads a skill only after you approve it in its thread. An
        approval lasts until a file of the skill changes.
      </p>
    </div>
  );
}
