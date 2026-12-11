import { useEffect, useState } from "react";
import {
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import {
  SettingsList,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type SkillList = StandardSchemaV1InferOutput<Contract["skills.list"]["output"]>;
type Skill = SkillList["skills"][number];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string | null {
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line === "" ? null : line;
}

function SkillRow({ skill }: { skill: Skill }) {
  const line = firstLine(skill.description);
  return (
    <div role="listitem" className="min-w-0 py-2.5 first:pt-0 last:pb-0">
      <p className="truncate font-mono text-sm text-foreground">{skill.name}</p>
      {line === null ? null : (
        <p
          className="truncate text-xs text-muted-foreground"
          title={skill.description}
        >
          {line}
        </p>
      )}
    </div>
  );
}

export function SkillsTab({ connectionId }: { connectionId: string }) {
  const rpc = useRpc<Contract>();
  const [listing, setListing] = useState<SkillList | null>(null);
  const [error, setError] = useState<string | null>(null);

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
          <SkillRow key={skill.uri} skill={skill} />
        ))}
      </SettingsList>
      {listing.error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {listing.error}
        </p>
      )}
    </div>
  );
}
