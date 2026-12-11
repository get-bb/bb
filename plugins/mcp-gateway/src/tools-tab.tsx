import { useCallback, useEffect, useState } from "react";
import {
  useRealtime,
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
type AskFirst = StandardSchemaV1InferOutput<
  Contract["tools.askFirst"]["output"]
>;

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
  asks,
  everyCall,
  onSwitch,
  onAsk,
}: {
  tool: Tool;
  pending: boolean;
  asks: boolean;
  everyCall: boolean;
  onSwitch(enabled: boolean): void;
  onAsk(on: boolean): void;
}) {
  const line = firstLine(tool.description) ?? firstLine(tool.title);
  const on = asks || everyCall;
  return (
    <div
      role="listitem"
      className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0"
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
        {tool.enabled ? (
          <button
            type="button"
            aria-label={`Ask before calling ${tool.tool}`}
            aria-pressed={on}
            data-state={on ? "on" : "off"}
            disabled={pending || everyCall}
            title={
              everyCall
                ? "bb asks before every call to this connection"
                : asks
                  ? "bb asks you before an agent calls this tool. Click to stop asking."
                  : "Ask before an agent calls this tool"
            }
            className={`mt-1.5 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default ${
              on
                ? "border-primary bg-primary text-primary-foreground"
                : "border-dashed border-border text-muted-foreground hover:border-solid hover:text-foreground"
            }`}
            onClick={() => onAsk(!asks)}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-3"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {on ? <path d="M3 8.5l3 3 7-7" /> : <path d="M8 3v10M3 8h10" />}
            </svg>
            Ask first
          </button>
        ) : null}
      </div>
      <Switch
        className="mt-0.5"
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
  const [askFirst, setAskFirst] = useState<AskFirst | null>(null);

  const loadAskFirst = useCallback((): void => {
    rpc
      .call("tools.askFirst", { connection: connectionId })
      .then(setAskFirst)
      .catch(() => undefined);
  }, [connectionId, rpc]);
  useEffect(loadAskFirst, [loadAskFirst]);
  useRealtime("access", loadAskFirst);

  const ask = async (tool: string | null, on: boolean): Promise<void> => {
    const key = tool ?? "";
    setPending((current) => new Set(current).add(key));
    setError(null);
    try {
      setAskFirst(
        await rpc.call("tools.setAskFirst", {
          connection: connectionId,
          tool,
          on,
        }),
      );
    } catch (askError) {
      setError(errorMessage(askError));
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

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
  const everyCall = askFirst?.connection === true;
  return (
    <div className="flex flex-col gap-3">
      {review}
      <SettingsList label="Approvals">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-foreground">Ask before every call</p>
            <p className="text-xs text-muted-foreground">
              bb shows a card in the thread before an agent calls any of these
              tools: allow once, always in that thread, or deny.
            </p>
          </div>
          <Switch
            aria-label="Ask before every call"
            checked={everyCall}
            disabled={askFirst === null || pending.has("")}
            onCheckedChange={(on) => void ask(null, on)}
          />
        </div>
      </SettingsList>
      <SettingsList label="Tools">
        {shown.map((tool) => (
          <ToolRow
            key={tool.name}
            tool={tool}
            pending={pending.has(tool.tool)}
            asks={askFirst?.tools.includes(tool.tool) === true}
            everyCall={everyCall}
            onSwitch={(enabled) => void toggle(tool, enabled)}
            onAsk={(on) => void ask(tool.tool, on)}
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
