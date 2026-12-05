import { WorkflowIcon } from "~/lib/icons";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { WorkflowOpening } from "../../threadWorkflowOpening";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "@astryxdesign/core/Button";
import { findRevealRef } from "./markdownFindContext";
import { shouldCollapseUserMessage } from "./MessagesTimeline.logic";

const FOLDED_SCRIPT_MASK =
  "linear-gradient(to bottom, black calc(100% - 1.75rem), transparent)";

/** The script as a fenced block, so it renders like any other code in the thread. */
function scriptMarkdown(script: string) {
  const longestRun = Math.max(
    2,
    ...(script.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longestRun + 1);
  return `${fence}javascript\n${script.trimEnd()}\n${fence}`;
}

/**
 * Opens a sub-thread whose task is a workflow's script: what the thread that started it calls
 * it, then the script.
 */
export function WorkflowOpeningBlock(props: {
  readonly opening: WorkflowOpening;
}) {
  const { opening } = props;
  const title = opening.title ?? "Workflow";
  return (
    <section
      aria-label={`Workflow started: ${title}`}
      className="flex min-w-0 flex-col gap-3 px-1 py-0.5"
      data-workflow-opening
    >
      <header className="flex min-w-0 items-start gap-2">
        <WorkflowIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-2xs font-medium text-muted-foreground">
            Workflow started
          </p>
          <h3
            className="truncate text-sm font-medium text-foreground"
            data-thread-find-text="true"
          >
            {title}
          </h3>
        </div>
      </header>
      <WorkflowScript script={opening.script} />
    </section>
  );
}

/** The script as highlighted code, folded like a long message until opened or found. */
function WorkflowScript(props: { readonly script: string }) {
  const [expanded, setExpanded] = useState(false);
  const revealRef = findRevealRef(() => setExpanded(true));
  const canFold = shouldCollapseUserMessage(props.script);
  const folded = canFold && !expanded;
  return (
    <div>
      <div
        ref={revealRef}
        className={cn("relative", folded && "max-h-44 overflow-hidden")}
        data-thread-find-text="true"
        data-thread-find-fold={folded ? "" : undefined}
        style={
          folded
            ? {
                WebkitMaskImage: FOLDED_SCRIPT_MASK,
                maskImage: FOLDED_SCRIPT_MASK,
              }
            : undefined
        }
      >
        <ChatMarkdown text={scriptMarkdown(props.script)} cwd={undefined} />
      </div>
      {canFold ? (
        <div className="-ms-1">
          <Button
            label={expanded ? "Show less" : "Show full script"}
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            data-scroll-anchor-ignore
            onClick={() => setExpanded((value) => !value)}
          />
        </div>
      ) : null}
    </div>
  );
}
