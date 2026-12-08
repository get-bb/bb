import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  definePluginApp,
  experimental_FollowUpComposer as FollowUpComposer,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_THREAD_ACTION_GROUPS as GROUPS,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useExperiment as useExperiment,
  experimental_useSidebarThreads as useSidebarThreads,
  useSdk,
  type ExperimentalProviderModelPickerRouting,
  type ExperimentalProviderModelPickerValue,
  type FollowUpRequest,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

export const REPLY_EXPERIMENT = "replyToThreads";
const DRAFT_KEY = "reply";

type Selection = ExperimentalProviderModelPickerValue;

const listeners = new Set<() => void>();
let recipients: readonly string[] | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getRecipients(): readonly string[] | null {
  return recipients;
}

function setRecipients(next: readonly string[] | null): void {
  recipients = next;
  for (const listener of listeners) listener();
}

export function openReply(threadIds: readonly string[]): void {
  setRecipients(threadIds);
}

function closeReply(): void {
  setRecipients(null);
}

function describeThreadCount(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

function isWorking(thread: PluginSidebarThread): boolean {
  return (
    thread.status === "starting" ||
    thread.status === "active" ||
    thread.status === "stopping"
  );
}

function sharedValue<T>(values: readonly T[]): T | null {
  const [first] = values;
  return first !== undefined && values.every((value) => value === first)
    ? first
    : null;
}

function sameSelection(left: Selection, right: Selection): boolean {
  return (
    left.providerId === right.providerId &&
    left.model === right.model &&
    left.reasoningLevel === right.reasoningLevel &&
    left.serviceTier === right.serviceTier
  );
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function useThreadDefaults(
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, Selection | null> | null {
  const sdk = useSdk();
  const key = threads
    .map((thread) => `${thread.id}:${thread.providerId}`)
    .join(",");
  const [loaded, setLoaded] = useState<{
    key: string;
    defaults: ReadonlyMap<string, Selection | null>;
  } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const targets = key.length === 0 ? [] : key.split(",");
    void Promise.all(
      targets.map(async (target) => {
        const [threadId = "", providerId = ""] = target.split(":");
        const defaults = await sdk.threads.defaultExecutionOptions({
          threadId,
          signal: abort.signal,
        });
        const selection: Selection | null =
          defaults === null
            ? null
            : {
                providerId,
                model: defaults.model,
                reasoningLevel: defaults.reasoningLevel,
                ...(defaults.serviceTier === undefined
                  ? {}
                  : { serviceTier: defaults.serviceTier }),
              };
        return [threadId, selection] as const;
      }),
    )
      .then((entries) => {
        if (!abort.signal.aborted)
          setLoaded({ key, defaults: new Map(entries) });
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoaded({ key, defaults: new Map() });
      });
    return () => abort.abort();
  }, [key, sdk]);
  return loaded?.key === key ? loaded.defaults : null;
}

function ReplyOverlay() {
  const threadIds = useSyncExternalStore(subscribe, getRecipients, () => null);
  const open = threadIds !== null && threadIds.length > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeReply();
      }}
    >
      <DialogContent
        hideCloseButton
        className="gap-0 border-0 bg-transparent p-0 shadow-none sm:max-w-2xl"
      >
        {open ? <ReplyComposer threadIds={threadIds} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ReplyComposer({ threadIds }: { threadIds: readonly string[] }) {
  const sdk = useSdk();
  const sidebar = useSidebarThreads();
  const byId = new Map(sidebar.threads.map((thread) => [thread.id, thread]));
  const threads = threadIds.flatMap((id) => {
    const thread = byId.get(id);
    return thread === undefined ? [] : [thread];
  });
  const defaults = useThreadDefaults(threads);
  const projectId = sharedValue(threads.map((thread) => thread.projectId));
  const providerId = sharedValue(threads.map((thread) => thread.providerId));
  const environmentId = sharedValue(
    threads.map((thread) => thread.environment?.id ?? null),
  );
  const selections =
    defaults === null
      ? []
      : threads.flatMap((thread) => {
          const selection = defaults.get(thread.id);
          return selection === undefined || selection === null
            ? []
            : [selection];
        });
  const [first] = selections;
  const differs =
    first !== undefined &&
    selections.some((selection) => !sameSelection(selection, first));
  const [picked, setPicked] = useState<Selection | null>(null);
  const override =
    picked === null || first === undefined
      ? null
      : differs || !sameSelection(picked, first)
        ? picked
        : null;
  const routing: ExperimentalProviderModelPickerRouting | undefined =
    environmentId !== null
      ? { kind: "environment", environmentId }
      : projectId !== null
        ? { kind: "project", projectId }
        : undefined;
  const workingCount = threads.filter(isWorking).length;
  const count = describeThreadCount(threadIds.length);

  const send = async (request: FollowUpRequest) => {
    const targets = [...threadIds];
    const results = await Promise.allSettled(
      targets.map((threadId) =>
        sdk.threads.send({
          threadId,
          input: request.input,
          mode: request.mode,
          ...(override === null
            ? {}
            : {
                model: override.model,
                reasoningLevel: override.reasoningLevel,
                ...(override.serviceTier === undefined
                  ? {}
                  : { serviceTier: override.serviceTier }),
              }),
          ...(request.sendAt === undefined ? {} : { sendAt: request.sendAt }),
          ...(request.pluginSubmission === undefined
            ? {}
            : { pluginSubmission: request.pluginSubmission }),
        }),
      ),
    );
    const failed = targets.flatMap((threadId, index) => {
      const result = results[index];
      return result?.status === "rejected"
        ? [{ threadId, reason: result.reason }]
        : [];
    });
    if (failed.length === 0) {
      toast.success(`Sent to ${describeThreadCount(targets.length)}`);
      closeReply();
      return;
    }
    openReply(failed.map((failure) => failure.threadId));
    const message = `Couldn't send to ${describeThreadCount(failed.length)}`;
    toast.error(message, {
      description: errorMessage(failed[0]?.reason),
    });
    throw new Error(message);
  };

  return (
    <>
      <DialogTitle className="sr-only">Reply to {count}</DialogTitle>
      <DialogDescription className="sr-only">
        One message, sent to each thread as a follow-up.
      </DialogDescription>
      <FollowUpComposer
        threadIds={threadIds}
        projectId={projectId}
        environmentId={environmentId}
        providerId={providerId}
        draftKey={DRAFT_KEY}
        autoFocus
        placeholder={
          threadIds.length === 1
            ? "Write a follow-up"
            : `Write a follow-up for all ${threadIds.length} threads`
        }
        submitLabel={`Send to ${count} (Enter)`}
        steerable={workingCount > 0}
        destination={
          <Recipients
            count={count}
            threads={threads}
            removable={threadIds.length > 1}
            trailing={
              workingCount === 0 ? null : (
                <span className="shrink-0">{workingCount} working</span>
              )
            }
            onRemove={(threadId) =>
              openReply(threadIds.filter((id) => id !== threadId))
            }
          />
        }
        executionControls={
          providerId === null || first === undefined ? null : (
            <ProviderModelPicker
              value={picked ?? first}
              onChange={setPicked}
              allowProviderChange={false}
              mixed={differs && picked === null}
              {...(routing === undefined ? {} : { routing })}
            />
          )
        }
        onSubmit={send}
      />
    </>
  );
}

function Recipients({
  count,
  threads,
  removable,
  trailing,
  onRemove,
}: {
  count: string;
  threads: readonly PluginSidebarThread[];
  removable: boolean;
  trailing: ReactNode;
  onRemove(threadId: string): void;
}) {
  const id = useId();
  const [isExpanded, setIsExpanded] = useState(false);
  return (
    <div className="text-xs text-subtle-foreground">
      <div className="flex min-h-7 items-center gap-1.5">
        <span className="flex h-6 shrink-0 items-center gap-1.5">
          <Icon name="ArrowTurnBackward" className="size-3.5" aria-hidden />
          To
        </span>
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={`${id}-recipients`}
          onClick={() => setIsExpanded((value) => !value)}
          className="group/recipients flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0 font-medium text-foreground">{count}</span>
          {isExpanded ? null : (
            <span className="min-w-0 truncate transition-colors group-hover/recipients:text-foreground">
              {threads.map((thread) => thread.displayTitle).join(", ")}
            </span>
          )}
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3 shrink-0 transition-[color,transform] group-hover/recipients:text-foreground",
              isExpanded && "rotate-180",
            )}
            aria-hidden
          />
        </button>
        <span className="ml-auto flex h-6 shrink-0 items-center gap-1.5 pl-2">
          {trailing}
          <button
            type="button"
            aria-label="Cancel reply"
            onClick={closeReply}
            className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="X" className="size-3" aria-hidden />
          </button>
        </span>
      </div>
      {isExpanded ? (
        <div className="flex pt-1 pb-0.5 pl-7">
          <ul
            id={`${id}-recipients`}
            aria-label="Recipients"
            className="flex max-h-20 min-w-0 flex-1 flex-wrap gap-1 overflow-y-auto"
          >
            {threads.map((thread) => (
              <li
                key={thread.id}
                className="flex h-6 max-w-56 min-w-0 items-center gap-1 rounded-full border border-[var(--pill-surface-border)] pr-0.5 pl-1.5 [background:var(--pill-surface)] shadow-[var(--pill-shadow)]"
              >
                <ThreadStatusGlyph
                  indicator={thread.indicator}
                  size="compact"
                />
                <span className="min-w-0 truncate text-foreground">
                  {thread.displayTitle}
                </span>
                {removable ? (
                  <button
                    type="button"
                    aria-label={`Remove ${thread.displayTitle}`}
                    className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-state-hover hover:text-foreground"
                    onClick={() => onRemove(thread.id)}
                  >
                    <Icon name="X" className="size-3" aria-hidden />
                  </button>
                ) : (
                  <span className="w-1.5" />
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "reply", component: ReplyOverlay });
  app.slots.experimental_threadAction({
    id: "reply",
    group: GROUPS.open,
    order: 5,
    title: "Reply to threads",
    icon: "ArrowTurnBackward",
    useData: () => useExperiment(REPLY_EXPERIMENT),
    item: () => null,
    experimental_bulkItem: ({ threads, data: enabled }) => {
      const active = threads.filter((thread) => thread.archivedAt === null);
      if (!enabled || active.length === 0) return null;
      return {
        label: `Reply to ${describeThreadCount(active.length)}`,
        icon: "ArrowTurnBackward",
        run: () => {
          window.setTimeout(
            () => openReply(active.map((thread) => thread.id)),
            0,
          );
        },
      };
    },
  });
});
