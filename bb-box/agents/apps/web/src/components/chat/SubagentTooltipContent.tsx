import type { EnvironmentThreadShell } from "~/model/state/shell";
import type {
  OrchestrationV2TurnItemStatus,
  OrchestrationProjectShell,
  OrchestrationV2Subagent,
} from "@bb-box/agents-shared/types";
import {
  resolveSubagentWorkspace,
  subagentDetailPreview,
} from "~/model/state/subagentDisplay";
import { formatModelSlugName } from "@bb-box/agents-shared/model";
import type { ReactNode } from "react";
import {
  CheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  FolderIcon,
  GitBranchIcon,
  TerminalIcon,
} from "~/lib/icons";
import { ThreadHoverCard } from "../ThreadHoverCard";
import { MiddleTruncate } from "~/components/common/MiddleTruncate";
import { ModelIcon } from "./ModelIcon";
import { cn } from "~/lib/utils";
import {
  AGENTS_PROVIDER_NAME,
  type ModelCatalog,
  type ModelOption,
} from "../../models";

/** The catalog's model a sub-agent reported, by its id or its name. */
function reportedModelOf(
  catalog: ModelCatalog | null | undefined,
  model: string | undefined,
): ModelOption | undefined {
  if (!catalog || !model) return undefined;
  return (
    catalog.models.find((candidate) => candidate.id === model) ??
    catalog.models.find(
      (candidate) => candidate.name.toLowerCase() === model.toLowerCase(),
    )
  );
}

/** A sub-agent's model as its card names it: the catalog's name, else the id it reported. */
export function subagentModelLabel(
  catalog: ModelCatalog | null | undefined,
  model: string | null,
): string {
  const reported = model?.trim();
  const known = reportedModelOf(catalog, reported);
  return known
    ? known.name
    : reported
      ? formatModelSlugName(reported)
      : "Not reported";
}

/** Geometry and preview limits stay identical in lineage and timeline tooltips. */
export function SubagentTooltipContent(props: {
  title: string;
  model: string | null;
  origin: OrchestrationV2Subagent["origin"];
  /** The deployment's models, once known. */
  catalog: ModelCatalog | null | undefined;
  elapsed?: ReactNode;
  parentThread?: Pick<EnvironmentThreadShell, "worktreePath"> | undefined;
  childThread?:
    | Pick<EnvironmentThreadShell, "branch" | "worktreePath" | "model">
    | undefined;
  parentProject?: Pick<OrchestrationProjectShell, "workspaceRoot"> | undefined;
  childProject?:
    | Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">
    | undefined;
  status: OrchestrationV2TurnItemStatus;
  result?: string | null | undefined;
  progress?: string | null | undefined;
}) {
  const modelLabel = subagentModelLabel(props.catalog, props.model);
  const metadata = resolveSubagentWorkspace(props);
  const preview = subagentDetailPreview(props);
  const model = props.model?.trim();
  const reportedId = reportedModelOf(props.catalog, model)?.id ?? model;
  // The sub-thread's own thinking, where it runs the model the sub-agent reported.
  const childModel =
    props.origin === "app_owned" ? props.childThread?.model : undefined;
  const childId = childModel
    ? (reportedModelOf(props.catalog, childModel.model.trim())?.id ??
      childModel.model.trim())
    : undefined;
  const effort = childId === reportedId ? childModel?.thinking : undefined;
  const working = ["running", "in_progress", "pending", "waiting"].includes(
    props.status,
  );
  const failed = ["failed", "error"].includes(props.status);
  const StatusIcon = working
    ? CircleDashedIcon
    : failed
      ? CircleXIcon
      : props.status === "completed"
        ? CheckIcon
        : CircleDashedIcon;
  return (
    <ThreadHoverCard title={props.title}>
      <div className="flex min-w-0 items-center gap-2">
        <ModelIcon
          fallbackName={AGENTS_PROVIDER_NAME}
          iconClassName="size-3 shrink-0 grayscale opacity-60"
        />
        <span className="inline-flex min-w-0 items-center gap-1 text-foreground/75">
          <span className="min-w-0 truncate">{modelLabel}</span>
          {effort ? (
            <span className="inline-flex shrink-0 items-center">
              ({effort})
            </span>
          ) : null}
        </span>
      </div>
      <div className="flex min-w-0 items-center justify-between gap-4">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-sm font-medium capitalize",
            working
              ? "text-info"
              : failed
                ? "text-error"
                : props.status === "completed"
                  ? "text-success"
                  : "text-muted-foreground",
          )}
        >
          <StatusIcon aria-hidden className="size-3 shrink-0" />
          {props.status.replaceAll("_", " ")}
        </span>
        {props.elapsed}
      </div>
      {metadata.map(({ label, value }) => {
        const Icon = label === "Branch" ? GitBranchIcon : FolderIcon;
        return (
          <div key={label} className="flex min-w-0 items-center gap-2">
            <Icon aria-hidden className="size-3 shrink-0" />
            <span className="sr-only">{label}</span>
            <MiddleTruncate value={value} className="flex" showTitle={false} />
          </div>
        );
      })}
      {preview ? (
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon aria-hidden className="size-3 shrink-0" />
          <MiddleTruncate value={preview} className="flex" showTitle={false} />
        </div>
      ) : null}
    </ThreadHoverCard>
  );
}
