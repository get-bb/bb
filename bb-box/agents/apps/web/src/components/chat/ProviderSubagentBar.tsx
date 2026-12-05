import { isOrchestrationV2WorkActive } from "@bb-box/agents-shared/types";
import { ArrowUpLeftIcon } from "~/lib/icons";
import { useLayoutEffect, useRef } from "react";

import {
  formatSubthreadStatus,
  type SubthreadStatus,
} from "../../threadStatus";
import { Button } from "@astryxdesign/core/Button";
import { ComposerSurface } from "./ComposerSurface";
import { ModelIcon } from "./ModelIcon";
import { AGENTS_PROVIDER_NAME } from "../../models";

export function ProviderSubagentBar(props: {
  /** The models are known: the provider's mark is drawn. */
  readonly showModelMaker: boolean;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
  readonly status: SubthreadStatus | null;
  readonly onOpenParent: (() => void) | null;
}) {
  const statusRef = useRef<HTMLSpanElement>(null);
  const { status } = props;
  const live = status !== null && isOrchestrationV2WorkActive(status.status);
  const modelDescription =
    props.effortLabel === null
      ? props.modelLabel
      : `${props.modelLabel}, ${props.effortLabel}`;
  const announcement = formatSubthreadStatus(
    status === null ? null : { ...status, startedAt: null },
    0,
  );

  // The label is written from an effect, and live bars tick through DOM
  // writes, so a running timer never re-renders the chat view.
  useLayoutEffect(() => {
    const update = () => {
      if (statusRef.current) {
        statusRef.current.textContent = formatSubthreadStatus(
          status,
          Date.now(),
        );
      }
    };
    update();
    if (!live) return;
    const id = setInterval(update, 1_000);
    return () => clearInterval(id);
  }, [live, status]);

  // It stands where the composer would be, so it is drawn on the composer's card. When the row is
  // short of room, "Runs on its own" goes first, then the model's name truncates; the timer and
  // the button keep their full width.
  return (
    <ComposerSurface.Main
      data-provider-subagent-bar="true"
      className="flex min-h-12 items-center gap-3 py-1.5 ps-4 pe-1.5 text-sm"
    >
      <span className="flex min-w-0 items-center gap-2">
        {props.showModelMaker ? (
          <ModelIcon
            fallbackName={AGENTS_PROVIDER_NAME}
            className="size-4 shrink-0"
            iconClassName="size-4"
          />
        ) : null}
        <span className="min-w-0 truncate font-medium text-foreground">
          {props.modelLabel}
        </span>
        {props.effortLabel === null ? null : (
          <span className="shrink-0 text-muted-foreground">
            {props.effortLabel}
          </span>
        )}
      </span>
      <span
        ref={statusRef}
        aria-hidden
        className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums"
      />
      <span role="status" className="sr-only">
        {`${modelDescription} subagent: ${announcement}`}
      </span>
      <span className="ms-auto shrink-0 whitespace-nowrap text-muted-foreground @max-[640px]/composer-surface:hidden">
        Runs on its own
      </span>
      {props.onOpenParent ? (
        <Button
          label="Open parent"
          size="sm"
          variant="ghost"
          className="ms-auto shrink-0 @min-[640px]/composer-surface:ms-0"
          icon={<ArrowUpLeftIcon className="size-4" />}
          onClick={props.onOpenParent}
        />
      ) : null}
    </ComposerSurface.Main>
  );
}
