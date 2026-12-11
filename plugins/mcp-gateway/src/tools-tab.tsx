import { useState } from "react";
import {
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import {
  SettingsList,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { Switch } from "@/components/ui/switch";
import type { rpcContract } from "./server.js";
import { ToolChanges } from "./tool-changes.js";

type Contract = typeof rpcContract;
type ToolList = StandardSchemaV1InferOutput<Contract["tools.list"]["output"]>;
type Tool = ToolList["tools"][number];

export const TOOLS_SHOWN = 6;
const TRUNCATE_ABOVE = 8;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string | null): string | null {
  if (text === null) return null;
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line === "" ? null : line;
}

function ToolRow({
  tool,
  pending,
  onSwitch,
}: {
  tool: Tool;
  pending: boolean;
  onSwitch(enabled: boolean): void;
}) {
  const line = firstLine(tool.description) ?? firstLine(tool.title);
  return (
    <div
      role="listitem"
      className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-sm text-foreground">
          {tool.tool}
        </p>
        {line === null ? null : (
          <p
            className="truncate text-xs text-muted-foreground"
            title={tool.description ?? undefined}
          >
            {line}
          </p>
        )}
      </div>
      <Switch
        aria-label={`${tool.tool} on for agents`}
        checked={tool.enabled}
        disabled={pending}
        onCheckedChange={onSwitch}
      />
    </div>
  );
}

export function ToolsTab({
  connectionId,
  connectionName,
  listing,
  onSwitched,
  onReviewed,
}: {
  connectionId: string;
  connectionName: string;
  listing: ToolList | null;
  onSwitched(tool: string, enabled: boolean): void;
  onReviewed(): void;
}) {
  const rpc = useRpc<Contract>();
  const [showAll, setShowAll] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const toggle = async (tool: Tool, enabled: boolean): Promise<void> => {
    setPending((current) => new Set(current).add(tool.tool));
    setError(null);
    onSwitched(tool.tool, enabled);
    try {
      await rpc.call("tools.setEnabled", {
        connection: connectionId,
        tool: tool.tool,
        enabled,
      });
    } catch (switchError) {
      onSwitched(tool.tool, !enabled);
      setError(errorMessage(switchError));
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(tool.tool);
        return next;
      });
    }
  };

  if (listing === null) {
    return (
      <SettingsList label="Tools">
        <SettingsListMessage>Loading the tools…</SettingsListMessage>
      </SettingsList>
    );
  }
  const review = (
    <ToolChanges
      connectionId={connectionId}
      connectionName={connectionName}
      changes={listing.changes ?? []}
      onReviewed={onReviewed}
    />
  );
  if (listing.tools.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {review}
        <SettingsList label="Tools">
          <SettingsListMessage
            tone={listing.failed.length > 0 ? "error" : "muted"}
          >
            {listing.failed[0]?.error ??
              ((listing.changes ?? []).length > 0
                ? "No approved tools yet."
                : "This server offers no tools.")}
          </SettingsListMessage>
        </SettingsList>
      </div>
    );
  }
  const truncated = !showAll && listing.tools.length > TRUNCATE_ABOVE;
  const shown = truncated ? listing.tools.slice(0, TOOLS_SHOWN) : listing.tools;
  const off = listing.tools.filter((tool) => !tool.enabled).length;
  return (
    <div className="flex flex-col gap-3">
      {review}
      <SettingsList label="Tools">
        {shown.map((tool) => (
          <ToolRow
            key={tool.name}
            tool={tool}
            pending={pending.has(tool.tool)}
            onSwitch={(enabled) => void toggle(tool, enabled)}
          />
        ))}
      </SettingsList>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {truncated
          ? `${TOOLS_SHOWN} of ${listing.tools.length} tools. `
          : `${listing.tools.length === 1 ? "1 tool" : `${listing.tools.length} tools`}${off === 0 ? "" : `, ${off} off`}. `}
        {truncated ? (
          <button
            type="button"
            className="font-medium text-foreground underline underline-offset-2"
            onClick={() => setShowAll(true)}
          >
            Show all
          </button>
        ) : (
          "A tool that is off is hidden from every agent."
        )}
      </p>
    </div>
  );
}
