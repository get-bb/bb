import { assistantCitationsToPlainText } from "@bb-box/agents-shared/assistantCitations";
import { serves } from "~/served";
import { replaceComposerContextReferences } from "@bb-box/agents-shared/composerContextReferences";
import type {
  ChatAttachment as ContractChatAttachment,
  MessageId,
  RunId,
  ThreadId,
} from "@bb-box/agents-shared/types";
import {
  Clock3Icon,
  CornerUpRightIcon,
  GripVerticalIcon,
  ListOrderedIcon,
  PencilIcon,
} from "~/lib/icons";
import { useId, useImperativeHandle, useRef, useState, type Ref } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import type { ThreadQueue } from "../../threadQueue";
import { queuedIdOfRun, threadCommands } from "../../state/threadCommands";
import { useThreadQueue } from "../../state/threadViews";
import { useAtomCommand } from "../../state/use-atom-command";
import { isImageAttachment, type ChatMessage } from "../../types";
import { cn } from "~/lib/utils";
import { ComposerBanner } from "./ComposerBanner";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
}

interface QueuedRowThumbnail {
  readonly key: string;
  readonly name: string;
  readonly url: string | null;
}

const QUEUED_RUN_DRAG_TYPE = "application/x-agents-queued-run";

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

function queuedImageResources(queue: ThreadQueue) {
  return queue.queued.flatMap(({ attachments }) =>
    attachments.flatMap((attachment) =>
      attachment.type === "image"
        ? [{ _tag: "attachment" as const, attachmentId: attachment.id }]
        : [],
    ),
  );
}

export function QueuedRunsControl({
  ref,
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  readonly steerShortcutLabel?: string | null;
  readonly editShortcutLabel?: string | null;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly onCancelEdit: () => void;
}) {
  const queue = useThreadQueue(props.threadId);
  const reorder = useAtomCommand(threadCommands.queueReorder);
  const promote = useAtomCommand(threadCommands.queuePromote);
  const cancel = useAtomCommand(threadCommands.queueRemove);
  const [expanded, setExpanded] = useState(true);
  const queueListId = useId();
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const [dragState, setDragState] = useState<{
    readonly runId: RunId;
    readonly insertIndex: number | null;
  } | null>(null);
  // Drags must start from the grip, not from an accidental text-drag on the
  // row. The grip arms its run id on pointerdown; dragstart verifies it.
  const dragArmedRunIdRef = useRef<RunId | null>(null);
  const steerInFlightRef = useRef(false);
  // Once the thread has heard of the message the optimistic copy is stale no
  // matter what happened to its run — keying on still-queued runs alone would
  // resurrect a phantom "pending" row after the run is cancelled or started.
  const queuedImageAttachmentResources = queuedImageResources(queue);
  const queuedImageAttachmentUrls = useAssetUrls(
    queuedImageAttachmentResources,
  );
  const queued = queue.queued;
  const activeRunId = queue.activeRunId;
  const queuedImageUrlById = new Map(
    queuedImageAttachmentUrls.flatMap((url, index) => {
      const resource = queuedImageAttachmentResources[index];
      return url && resource ? [[resource.attachmentId, url] as const] : [];
    }),
  );
  const optimisticQueued = props.optimisticMessages.filter(
    (message) =>
      message.inputIntent === "queued_turn" && !queue.heard.has(message.id),
  );
  const items = [
    ...queued.map(({ runId, messageId, text, attachments }, serverIndex) => ({
      key: runId,
      runId,
      messageId,
      serverIndex,
      text,
      attachments,
      thumbnails: attachments
        .filter((attachment) => attachment.type === "image")
        .map<QueuedRowThumbnail>((attachment) => ({
          key: attachment.id,
          name: attachment.name,
          url: queuedImageUrlById.get(attachment.id) ?? null,
        })),
      pending: false,
    })),
    ...optimisticQueued.map((message) => ({
      key: message.id,
      runId: null,
      messageId: null,
      serverIndex: null,
      text: message.text,
      attachments: [] as ReadonlyArray<ContractChatAttachment>,
      thumbnails: (message.attachments ?? [])
        .filter(isImageAttachment)
        .map<QueuedRowThumbnail>((attachment) => ({
          key: attachment.id,
          name: attachment.name,
          url: attachment.previewUrl ?? null,
        })),
      pending: true,
    })),
  ];

  // agents: what may be done to a queued message is what the backend serves here.
  const can = {
    reorder: serves("threads.queueReorder"),
    edit: serves("threads.queueEdit"),
    steer: serves("threads.queuePromote"),
    remove: serves("threads.queueRemove"),
  };

  const move = async (runId: RunId, beforeRunId: RunId | null) => {
    setBusyRunId(runId);
    await reorder({
      threadId: props.threadId,
      queuedId: queuedIdOfRun(runId),
      beforeId: beforeRunId === null ? null : queuedIdOfRun(beforeRunId),
    });
    setBusyRunId(null);
  };

  const completeDrag = (runId: RunId, insertIndex: number | null) => {
    setDragState(null);
    dragArmedRunIdRef.current = null;
    if (insertIndex === null || busyRunId !== null) return;
    const draggedIndex = queued.findIndex((one) => one.runId === runId);
    if (draggedIndex === -1) return;
    if (insertIndex === draggedIndex || insertIndex === draggedIndex + 1)
      return;
    void move(runId, queued[insertIndex]?.runId ?? null);
  };

  const steer = async (queuedRunId: RunId) => {
    if (activeRunId === null || steerInFlightRef.current) return;
    steerInFlightRef.current = true;
    setBusyRunId(queuedRunId);
    await promote({
      threadId: props.threadId,
      queuedId: queuedIdOfRun(queuedRunId),
    });
    steerInFlightRef.current = false;
    setBusyRunId(null);
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (!next || activeRunId === null || !can.steer) return false;
      if (!repeat && busyRunId === null) void steer(next.runId);
      return true;
    },
    // Declines while a queued message is already being edited so the key keeps
    // moving the caret inside that draft.
    editLatest(repeat) {
      const latest = queued.at(-1);
      if (
        !latest ||
        !can.edit ||
        props.editingRunId !== null ||
        busyRunId !== null
      )
        return false;
      if (!repeat) {
        setExpanded(true);
        props.onEditQueuedRun({
          runId: latest.runId,
          messageId: latest.messageId,
          text: latest.text,
          attachments: latest.attachments,
        });
      }
      return true;
    },
  }));

  if (items.length === 0) return null;

  const remove = async (runId: RunId) => {
    setBusyRunId(runId);
    await cancel({ threadId: props.threadId, queuedId: queuedIdOfRun(runId) });
    setBusyRunId(null);
  };

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        role="region"
        aria-label={`${items.length} queued message${items.length === 1 ? "" : "s"}`}
        aria-live="polite"
        data-chat-composer-collapsed-controls="true"
        className="relative z-0"
      >
        <ComposerBanner.Row
          render={<button type="button" />}
          aria-label={
            expanded ? "Collapse queued messages" : "Expand queued messages"
          }
          aria-expanded={expanded}
          aria-controls={queueListId}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setExpanded((value) => !value)}
        >
          <ComposerBanner.Icon>
            <ListOrderedIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="text-muted-foreground">
            Queued
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <ComposerBanner.Count>{items.length}</ComposerBanner.Count>
            <ComposerBanner.ToggleIcon expanded={expanded} />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        <ComposerBanner.Scroll
          className={cn("max-h-32", !expanded && "hidden")}
        >
          <ComposerBanner.Children render={<ol />} id={queueListId}>
            {items.map((item) => {
              const previewText = assistantCitationsToPlainText(
                replaceComposerContextReferences(item.text, (reference) =>
                  reference.kind === "image" && item.thumbnails.length > 0
                    ? ""
                    : reference.label,
                ),
              ).trim();
              const rowRunId = item.runId;
              const rowServerIndex = item.serverIndex;
              const isEditing =
                rowRunId !== null && rowRunId === props.editingRunId;
              const rowDraggable =
                can.reorder &&
                rowRunId !== null &&
                rowServerIndex !== null &&
                busyRunId === null;
              return (
                <ComposerBanner.Row
                  render={<li />}
                  key={item.key}
                  aria-current={isEditing ? "true" : undefined}
                  className={cn(
                    "relative rounded-sm",
                    isEditing && "bg-accent text-accent-foreground",
                    dragState !== null &&
                      dragState.runId === item.runId &&
                      "opacity-50",
                  )}
                  draggable={rowDraggable}
                  onDragStart={(event) => {
                    if (
                      item.runId === null ||
                      dragArmedRunIdRef.current !== item.runId
                    ) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.setData(
                      QUEUED_RUN_DRAG_TYPE,
                      item.runId,
                    );
                    event.dataTransfer.effectAllowed = "move";
                    setDragState({ runId: item.runId, insertIndex: null });
                  }}
                  onDragEnd={() => {
                    dragArmedRunIdRef.current = null;
                    setDragState(null);
                  }}
                  onDragOver={(event) => {
                    if (dragState === null || item.serverIndex === null) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    const rect = event.currentTarget.getBoundingClientRect();
                    const insertIndex =
                      event.clientY < rect.top + rect.height / 2
                        ? item.serverIndex
                        : item.serverIndex + 1;
                    if (dragState.insertIndex !== insertIndex) {
                      setDragState({ runId: dragState.runId, insertIndex });
                    }
                  }}
                  onDrop={(event) => {
                    if (dragState === null) return;
                    event.preventDefault();
                    completeDrag(dragState.runId, dragState.insertIndex);
                  }}
                >
                  {item.serverIndex !== null &&
                  dragState?.insertIndex === item.serverIndex ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 top-0 h-0.5 rounded bg-primary/70"
                    />
                  ) : null}
                  {item.serverIndex === queued.length - 1 &&
                  dragState?.insertIndex === queued.length ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 rounded bg-primary/70"
                    />
                  ) : null}
                  <ComposerBanner.Icon aria-hidden={false}>
                    {can.reorder &&
                    rowRunId !== null &&
                    rowServerIndex !== null ? (
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label="Reorder queued message (drag, or press the arrow keys)"
                        icon={<GripVerticalIcon className="size-4" />}
                        className="cursor-grab active:cursor-grabbing disabled:cursor-default"
                        isDisabled={busyRunId !== null}
                        onPointerDown={() => {
                          dragArmedRunIdRef.current = rowRunId;
                        }}
                        onKeyDown={(event) => {
                          if (busyRunId !== null) return;
                          if (event.key === "ArrowUp" && rowServerIndex > 0) {
                            event.preventDefault();
                            void move(
                              rowRunId,
                              queued[rowServerIndex - 1]?.runId ?? null,
                            );
                          }
                          if (
                            event.key === "ArrowDown" &&
                            rowServerIndex < queued.length - 1
                          ) {
                            event.preventDefault();
                            void move(
                              rowRunId,
                              queued[rowServerIndex + 2]?.runId ?? null,
                            );
                          }
                        }}
                      />
                    ) : null}
                  </ComposerBanner.Icon>
                  <ComposerBanner.Content className="text-foreground">
                    {isEditing ? (
                      <span className="sr-only">Editing queued message: </span>
                    ) : null}
                    {item.pending ? (
                      <Clock3Icon
                        aria-label="Saving queued message"
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                    ) : null}
                    {item.thumbnails.length > 0 ? (
                      <span className="flex shrink-0 items-center gap-0.5">
                        {item.thumbnails.map((thumbnail) => (
                          <span
                            key={thumbnail.key}
                            className="size-4 overflow-hidden rounded border border-border bg-background"
                          >
                            {thumbnail.url ? (
                              <img
                                src={thumbnail.url}
                                alt={thumbnail.name}
                                className="size-full object-cover"
                              />
                            ) : (
                              <span
                                aria-label={thumbnail.name}
                                className="block size-full bg-muted"
                              />
                            )}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    <Text
                      maxLines={1}
                      color="inherit"
                      className="min-w-0 flex-1 text-[length:inherit]"
                    >
                      {previewText}
                    </Text>
                  </ComposerBanner.Content>
                  <ComposerBanner.Actions>
                    {isEditing ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Cancel editing queued message"
                        onClick={props.onCancelEdit}
                      >
                        Cancel
                      </Button>
                    ) : (
                      <>
                        {can.edit ? (
                          <IconButton
                            size="sm"
                            variant="ghost"
                            label="Edit queued message"
                            tooltip={`Edit in the composer${item.serverIndex === queued.length - 1 && props.editShortcutLabel ? ` (${props.editShortcutLabel})` : ""}`}
                            icon={<PencilIcon className="size-3.5" />}
                            isDisabled={
                              item.runId === null || busyRunId !== null
                            }
                            onClick={() => {
                              if (
                                item.runId !== null &&
                                item.messageId !== null
                              ) {
                                props.onEditQueuedRun({
                                  runId: item.runId,
                                  messageId: item.messageId,
                                  text: item.text,
                                  attachments: item.attachments,
                                });
                              }
                            }}
                          />
                        ) : null}
                        {can.steer ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            label="Steer"
                            tooltip={
                              activeRunId === null
                                ? "There is no active run to steer"
                                : `Send as a steer instead${item.serverIndex === 0 && props.steerShortcutLabel ? ` (${props.steerShortcutLabel})` : ""}`
                            }
                            icon={<CornerUpRightIcon className="size-3.5" />}
                            isDisabled={
                              item.runId === null ||
                              busyRunId !== null ||
                              activeRunId === null
                            }
                            onClick={() => {
                              if (item.runId !== null) {
                                void steer(item.runId);
                              }
                            }}
                          />
                        ) : null}
                        {can.remove ? (
                          <Tooltip content="Remove from queue">
                            <ComposerBanner.Dismiss
                              aria-label="Remove queued message"
                              disabled={
                                item.runId === null || busyRunId !== null
                              }
                              onClick={() => {
                                if (item.runId !== null)
                                  void remove(item.runId);
                              }}
                            />
                          </Tooltip>
                        ) : null}
                      </>
                    )}
                  </ComposerBanner.Actions>
                </ComposerBanner.Row>
              );
            })}
          </ComposerBanner.Children>
        </ComposerBanner.Scroll>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
