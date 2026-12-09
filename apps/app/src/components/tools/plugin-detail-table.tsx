import { useId, useState } from "react";
import type { ReactNode } from "react";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { type IconName } from "@bb/shared-ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import { cn } from "@bb/shared-ui/lib/utils";

export const PLUGIN_DETAIL_PRIMARY_COLUMN_CLASS =
  "w-40 @min-[40rem]/plugin-detail:w-48";

export const PLUGIN_DETAIL_HEADER_CELL_CLASS = "bg-surface-recessed/55";

const DETAIL_ROW_GRID =
  "grid grid-cols-1 @min-[28rem]/plugin-detail:grid-cols-[10rem_minmax(0,1fr)] @min-[40rem]/plugin-detail:grid-cols-[12rem_minmax(0,1fr)]";

export function PluginDetailTable({ children }: { children: ReactNode }) {
  return (
    <div className="@container/plugin-detail max-w-full overflow-hidden rounded-lg border border-border bg-card align-top">
      <table className="block w-full max-w-full border-collapse text-left">
        <tbody className="block divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

const CELL = "py-1.5 align-top text-sm leading-snug";

export function PluginDetailGlyph({
  icon,
  label,
  className,
  shine = false,
}: {
  icon: IconName;
  label: string;
  className?: string;
  shine?: boolean;
}) {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={label}
            tabIndex={0}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ActivityMotion
              motion="shine"
              active={shine}
              icon={icon}
              iconClassName={cn("size-4", className)}
              aria-hidden
            />
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function PluginDetailRow({
  glyph,
  name,
  nameClassName,
  mono = false,
  detail,
}: {
  glyph: ReactNode;
  name: ReactNode;
  nameClassName?: string;
  mono?: boolean;
  detail: ReactNode;
}) {
  const hasDetail = detail !== null && detail !== undefined && detail !== "";
  const detailId = useId();
  const [expanded, setExpanded] = useState(false);
  const isLongDescription = typeof detail === "string" && detail.length > 180;
  return (
    <tr className={hasDetail ? DETAIL_ROW_GRID : "grid grid-cols-1"}>
      <th
        scope="row"
        className={cn(
          CELL,
          PLUGIN_DETAIL_HEADER_CELL_CLASS,
          "flex items-center text-left font-normal",
          hasDetail
            ? "border-b border-border px-4 @min-[28rem]/plugin-detail:border-b-0 @min-[28rem]/plugin-detail:border-r @min-[28rem]/plugin-detail:pr-2"
            : "px-4",
        )}
        colSpan={hasDetail ? undefined : 2}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex shrink-0">{glyph}</span>
          <span
            className={cn(
              "min-w-0 break-words text-foreground",
              mono && "font-mono",
              nameClassName,
            )}
          >
            {name}
          </span>
        </span>
      </th>
      {hasDetail ? (
        <td
          id={detailId}
          className={cn(
            CELL,
            "px-4 text-xs leading-normal text-muted-foreground @min-[28rem]/plugin-detail:pl-2",
          )}
        >
          <div
            className={cn(
              "space-y-2 break-words leading-relaxed",
              isLongDescription && !expanded && "line-clamp-3",
            )}
          >
            {detail}
          </div>
          {isLongDescription ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={detailId}
              className="mt-2 rounded-sm text-xs font-medium text-subtle-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? "Show less" : "Show full description"}
            </button>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}
