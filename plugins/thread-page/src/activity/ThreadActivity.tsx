import { useState } from "react";
import { Threads } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import type { ThreadActivityProps } from "@get-bb/plugin/bb-only";
import { showErrorToast } from "@get-bb/plugin/ui";
import { ThreadBackgroundCommandsCard } from "./ThreadBackgroundCommandsCard";
import { ThreadPromptModeCard } from "./ThreadPromptModeCard";
import { ThreadTodoCard } from "./ThreadTodoCard";
import { ThreadWorkflowStack } from "./ThreadWorkflowStack";

function useExpandedWorkflows() {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  return {
    expanded,
    toggle(workflowId: string) {
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(workflowId)) next.add(workflowId);
        return next;
      });
    },
  };
}

export function ThreadActivity({
  threadId,
  workflows,
  backgroundTasks,
  todos,
  plan,
}: ThreadActivityProps) {
  const threads = useService(Threads);
  const [todosOpen, setTodosOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [stackOpenIn, setStackOpenIn] = useState<string | null>(null);
  const workflowCards = useExpandedWorkflows();
  const running = workflows.filter(({ status }) => status === "pending");
  if (stackOpenIn !== null && running.length < 2) setStackOpenIn(null);
  return (
    <>
      <ThreadWorkflowStack
        workflows={workflows}
        isStackExpanded={stackOpenIn === threadId}
        onToggleStack={() =>
          setStackOpenIn((current) => (current === threadId ? null : threadId))
        }
        expandedWorkflowIds={workflowCards.expanded}
        onToggleWorkflow={workflowCards.toggle}
      />
      <ThreadBackgroundCommandsCard
        commands={backgroundTasks}
        isExpanded={tasksOpen}
        onToggle={() => setTasksOpen((open) => !open)}
        onStop={({ itemId }) => {
          threads.tasks.stop(threadId, itemId).catch((error: unknown) =>
            showErrorToast({
              error,
              fallbackMessage: "Failed to stop background task.",
            }),
          );
        }}
      />
      <ThreadPromptModeCard plan={plan} />
      <ThreadTodoCard
        pendingTodos={todos}
        isExpanded={todosOpen}
        onToggle={() => setTodosOpen((open) => !open)}
      />
    </>
  );
}
