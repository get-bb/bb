import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Skeleton } from "@astryxdesign/core/Skeleton";

export type DiffPanelMode = "inline" | "sheet" | "sidebar" | "embedded";

function getDiffPanelHeaderRowClassName(mode: DiffPanelMode) {
  return cn(
    "flex items-center justify-between gap-2",
    // Embedded in the right panel, the toolbar's label starts on the panel's 16px left inset,
    // under the tab above it and over the files' chevrons (DiffPanel's start content steps
    // back by the button's own padding).
    mode === "embedded" ? "ps-0 pe-2" : "px-4",
    "flex h-10 min-h-10 shrink-0 items-center border-b border-border bg-background in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent",
  );
}

export function DiffPanelShell(props: {
  mode: DiffPanelMode;
  header: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-full min-w-0 flex-col bg-background",
        props.mode === "inline"
          ? "w-[42vw] min-w-[360px] max-w-[560px] shrink-0 border-l border-border"
          : "w-full",
      )}
    >
      {
        <div
          className={getDiffPanelHeaderRowClassName(props.mode)}
          data-surface-subheader
        >
          {props.header}
        </div>
      }
      {props.children}
    </div>
  );
}

export function DiffFileHeaderSkeleton({
  titleWidth,
}: {
  titleWidth: "short" | "medium" | "long";
}) {
  return (
    <div className="flex h-8 items-center gap-2 px-2 pr-3">
      <div className="flex size-5 shrink-0 items-center justify-center">
        <Skeleton width={10} height={10} radius={1} />
      </div>
      <Skeleton width={20} height={20} radius={1} className="shrink-0" />
      <Skeleton
        height={12}
        radius="rounded"
        width={
          titleWidth === "short"
            ? "40%"
            : titleWidth === "medium"
              ? "50%"
              : "60%"
        }
        className={
          titleWidth === "short"
            ? "max-w-52"
            : titleWidth === "medium"
              ? "max-w-64"
              : "max-w-72"
        }
      />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Skeleton height={12} width={20} radius="rounded" />
        <Skeleton height={12} width={20} radius="rounded" />
      </div>
    </div>
  );
}

function DiffCodeLineSkeleton({
  width,
}: {
  width: "short" | "medium" | "long";
}) {
  return (
    <div className="flex items-center gap-3">
      <Skeleton height={10} width={20} radius="rounded" className="shrink-0" />
      <Skeleton
        height={10}
        radius="rounded"
        width={width === "short" ? "60%" : width === "medium" ? "66%" : "80%"}
      />
    </div>
  );
}

export function DiffPanelLoadingState(props: { label: string }) {
  return (
    <div
      className="min-h-0 flex-1 overflow-hidden bg-background"
      role="status"
      aria-live="polite"
      aria-label={props.label}
    >
      <DiffFileHeaderSkeleton titleWidth="medium" />
      <div className="flex h-6 items-center gap-2 px-2 pr-3">
        <div className="h-px flex-1 bg-border" />
        <Skeleton height={10} width={96} radius="rounded" />
        <div className="h-px flex-1 bg-border" />
      </div>
      <div className="space-y-2 px-3 py-2">
        <DiffCodeLineSkeleton width="medium" />
        <DiffCodeLineSkeleton width="long" />
        <DiffCodeLineSkeleton width="short" />
      </div>
      <DiffFileHeaderSkeleton titleWidth="short" />
      <DiffFileHeaderSkeleton titleWidth="long" />
      <span className="sr-only">{props.label}</span>
    </div>
  );
}
