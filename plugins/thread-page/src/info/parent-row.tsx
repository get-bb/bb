import { useMemo, useState } from "react";
import { Navigate, Threads } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import {
  DetailRow,
  showErrorToast,
  ThreadTitleText as ThreadTitle,
  useSidebarThreads,
  UrlLink,
  type ThreadInfoProps,
  type SidebarThread,
} from "@get-bb/plugin/ui";
import { useThread } from "../use-thread.js";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_TEXT_SM_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import ParentThreadPicker from "./parent-thread-picker";

interface ParentOption {
  value: string;
  label: string;
  searchText: string;
}

function collectDescendantIds(
  threadId: string,
  threads: readonly SidebarThread[],
): ReadonlySet<string> {
  const childrenByParentId = new Map<string, SidebarThread[]>();
  for (const thread of threads) {
    if (thread.parentThreadId === null) continue;
    const children = childrenByParentId.get(thread.parentThreadId);
    if (children) children.push(thread);
    else childrenByParentId.set(thread.parentThreadId, [thread]);
  }
  const descendants = new Set<string>();
  const stack = [...(childrenByParentId.get(threadId) ?? [])];
  while (stack.length > 0) {
    const child = stack.pop();
    if (child === undefined || descendants.has(child.id)) continue;
    descendants.add(child.id);
    stack.push(...(childrenByParentId.get(child.id) ?? []));
  }
  return descendants;
}

function buildParentOptions({
  threadId,
  projectThreads,
  parentThreadId,
  parentLabel,
}: {
  threadId: string;
  projectThreads: readonly SidebarThread[];
  parentThreadId: string | null;
  parentLabel: string;
}): ParentOption[] {
  const descendants = collectDescendantIds(threadId, projectThreads);
  const options: ParentOption[] = [
    { value: "none", label: "None", searchText: "None" },
  ];
  const seen = new Set<string>(["none"]);
  const addOption = (value: string, label: string, searchText: string) => {
    if (value === threadId || descendants.has(value) || seen.has(value)) {
      return;
    }
    seen.add(value);
    options.push({ value, label, searchText });
  };
  if (parentThreadId !== null) {
    const parent = projectThreads.find(
      (thread) => thread.id === parentThreadId,
    );
    addOption(parentThreadId, parentLabel, parent?.displayTitle ?? parentLabel);
  }
  const threadIdsWithChildren = new Set<string>();
  for (const thread of projectThreads) {
    if (thread.parentThreadId !== null) {
      threadIdsWithChildren.add(thread.parentThreadId);
    }
  }
  for (const hasChildren of [true, false]) {
    for (const candidate of projectThreads) {
      if (
        candidate.isHidden ||
        threadIdsWithChildren.has(candidate.id) !== hasChildren
      ) {
        continue;
      }
      addOption(
        candidate.id,
        candidate.title?.trim() ? candidate.title : "Parent thread",
        candidate.displayTitle,
      );
    }
  }
  return options;
}

export default function ParentRow({ threadId }: ThreadInfoProps) {
  const thread = useThread(threadId);
  const parentThreadId = thread?.parentThreadId ?? null;
  const parent = useThread(parentThreadId);
  const threads = useService(Threads);
  const navigate = useService(Navigate);
  const [isPending, setIsPending] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const { threads: projectThreads, status } = useSidebarThreads({
    projectFilter: { projectId: thread?.projectId },
    enabled: isPickerOpen,
  });
  const parentTitle = parent?.title;
  const parentLabel =
    parentTitle && parentTitle.trim().length > 0
      ? parentTitle
      : (parentThreadId ?? "Parent thread");
  const options = useMemo(
    () =>
      buildParentOptions({
        threadId,
        projectThreads,
        parentThreadId,
        parentLabel,
      }),
    [parentLabel, parentThreadId, projectThreads, threadId],
  );
  if (thread === null) return null;
  const canAssignToParent =
    thread.parentThreadId === null && thread.visibility !== "hidden";
  if (parentThreadId === null && !canAssignToParent) return null;

  const assignParent = (nextParentThreadId: string | null) => {
    if (isPending) return;
    setIsPending(true);
    threads
      .update(thread.id, { parentThreadId: nextParentThreadId })
      .catch((error: unknown) => {
        showErrorToast({
          error,
          fallbackMessage: "Failed to assign parent thread.",
        });
      })
      .finally(() => setIsPending(false));
  };

  return (
    <DetailRow icon="UserRound" label="Parent">
      {parentThreadId !== null ? (
        <div
          className={cn(
            "inline-flex max-w-full min-w-0 items-center gap-1 text-foreground",
            COARSE_POINTER_TEXT_SM_CLASS,
          )}
        >
          <UrlLink
            href={navigate.threadHref(parentThreadId)}
            className={cn(
              "block min-w-0 text-foreground no-underline transition-[text-decoration-color] duration-150 hover:underline hover:underline-offset-2",
              COARSE_POINTER_TEXT_SM_CLASS,
            )}
          >
            <ThreadTitle title={parentLabel} tooltip />
          </UrlLink>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-3.5 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-transparent hover:text-foreground [&_[data-icon-root]]:size-3 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&_[data-icon-root]]:size-5"
            disabled={isPending}
            onClick={() => assignParent(null)}
            aria-label="Clear parent thread"
          >
            <Icon name="X" />
          </Button>
        </div>
      ) : (
        <ParentThreadPicker
          value="none"
          options={options}
          isLoading={status === "loading"}
          disabled={isPending}
          onChange={(value) => assignParent(value === "none" ? null : value)}
          onOpenChange={setIsPickerOpen}
        />
      )}
    </DetailRow>
  );
}
