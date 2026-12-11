import { useState } from "react";
import {
  experimental_Icon as Icon,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { changeDiff, hasChanges } from "./line-diff.js";
import type { DiffPart } from "./line-diff.js";
import type { rpcContract } from "./server.js";

type Contract = typeof rpcContract;
type ToolList = StandardSchemaV1InferOutput<Contract["tools.list"]["output"]>;
export type ToolChange = NonNullable<ToolList["changes"]>[number];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const LINE_TONE = {
  added: "bg-success/10 text-foreground",
  removed: "bg-destructive/10 text-muted-foreground",
  same: "text-muted-foreground",
} as const;

function DiffBlock({ label, parts }: { label: string; parts: DiffPart[] }) {
  if (parts.length === 0) return null;
  if (!hasChanges(parts)) {
    return <p className="text-xs text-muted-foreground">{label}: unchanged</p>;
  }
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
      <div
        role="group"
        aria-label={label}
        className="max-h-72 overflow-auto rounded-md border border-border bg-background py-1 font-mono text-xs"
      >
        {parts.map((part, index) =>
          part.kind === "skipped" ? (
            <div key={index} className="px-2 py-0.5 text-muted-foreground">
              … {part.count} unchanged {part.count === 1 ? "line" : "lines"}
            </div>
          ) : (
            <div
              key={index}
              className={`flex gap-2 whitespace-pre-wrap break-words px-2 ${LINE_TONE[part.kind]}`}
            >
              <span aria-hidden className="w-2 shrink-0 select-none">
                {part.kind === "added"
                  ? "+"
                  : part.kind === "removed"
                    ? "−"
                    : " "}
              </span>
              <span className="min-w-0">
                <span className="sr-only">
                  {part.kind === "added"
                    ? "Added: "
                    : part.kind === "removed"
                      ? "Removed: "
                      : ""}
                </span>
                {part.text === "" ? " " : part.text}
              </span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function ChangeCard({
  change,
  busy,
  onDecide,
}: {
  change: ToolChange;
  busy: boolean;
  onDecide(decision: "approve" | "keep-hidden"): void;
}) {
  const diff = changeDiff(change.before, change.after);
  const notes = [
    ...(change.keptHidden ? ["kept hidden"] : []),
    ...(change.enabled ? [] : ["switched off"]),
  ];
  return (
    <li
      aria-label={`${change.tool}: ${change.kind === "new" ? "new tool" : "changed"}`}
      className="flex flex-col gap-2 border-t border-warning/20 pt-3 first:border-t-0 first:pt-0"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-foreground">{change.tool}</span>
        <span className="rounded-full border border-warning/40 px-2 py-0.5 text-xs text-warning-text">
          {change.kind === "new" ? "New tool" : "Changed"}
        </span>
        {notes.length === 0 ? null : (
          <span className="text-xs text-muted-foreground">
            {notes.join(" · ")}
          </span>
        )}
      </div>
      {change.after === null ? (
        <p className="text-xs text-muted-foreground">
          Its definition is {Math.ceil(change.size / 1024)} KB, too large for bb
          to keep for review.
        </p>
      ) : (
        <>
          <DiffBlock label="Description" parts={diff.description} />
          <DiffBlock label="Inputs and other fields" parts={diff.details} />
        </>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => onDecide("approve")}
        >
          Approve
        </Button>
        {change.keptHidden ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onDecide("keep-hidden")}
          >
            Keep hidden
          </Button>
        )}
      </div>
    </li>
  );
}

export function ToolChanges({
  connectionId,
  connectionName,
  changes,
  onReviewed,
}: {
  connectionId: string;
  connectionName: string;
  changes: readonly ToolChange[];
  onReviewed(): void;
}) {
  const rpc = useRpc<Contract>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (changes.length === 0) return null;

  const decide = async (
    decision: "approve" | "keep-hidden",
    chosen: readonly ToolChange[],
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await rpc.call("tools.review", {
        connection: connectionId,
        decision,
        tools: chosen.map((change) => ({
          tool: change.tool,
          digest: change.digest,
        })),
      });
      onReviewed();
    } catch (reviewError) {
      setError(errorMessage(reviewError));
    } finally {
      setBusy(false);
    }
  };

  const count =
    changes.length === 1 ? "1 tool change" : `${changes.length} tool changes`;
  return (
    <section
      aria-label="Changes to review"
      className="flex flex-col gap-3 rounded-lg border border-warning/20 bg-warning/5 p-3"
    >
      <div className="flex items-start gap-2">
        <Icon
          name="AlertTriangle"
          className="mt-0.5 size-4 shrink-0 text-warning"
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-medium text-foreground">
            {count} to review
          </h4>
          <p className="text-xs text-muted-foreground">
            {connectionName} added or changed these tools since they were last
            approved. Agents can't see or call them until you approve. Read the
            description and inputs: a server can use them to give agents
            instructions.
          </p>
        </div>
        {changes.length > 1 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("approve", changes)}
          >
            Approve all
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-3">
        {changes.map((change) => (
          <ChangeCard
            key={change.tool}
            change={change}
            busy={busy}
            onDecide={(decision) => void decide(decision, [change])}
          />
        ))}
      </ul>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
