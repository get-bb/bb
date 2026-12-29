import { useCallback, useContext, useMemo, useRef, useState } from "react";
import type {
  ComposerView,
  FollowUpComposerProps,
  FollowUpRequest,
} from "@get-bb/plugin-sdk";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  emptyPromptDraftState,
  isPromptDraftEmpty,
  mergeUnsentPromptDraft,
  promptDraftToInput,
  type PromptDraftState,
} from "@bb/client-core";
import { PluginContext } from "@/components/plugin/plugin-context";
import {
  composerScopeIdentity,
  usePluginComposerStaticViewModel,
  type ComposerDraftStore,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  ComposerExtensionHost,
  useComposerExtensionController,
} from "@/components/plugin/ComposerExtensionHost";
import { ComposerBannersSlot } from "@/components/plugin/PluginComposerBanners";
import { PROMPT_STACK_TRACK_CLASS } from "@/components/promptbox/banner/PromptStackCard";
import {
  ComposerBox,
  type AttachmentsConfig,
  type PromptBoxHandle,
  type TypeaheadConfig,
} from "@/components/promptbox/ComposerBox";
import type { AttachmentDraft } from "@/components/promptbox/usePendingAttachmentUploads";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import { useDraftAttachmentUploads } from "@/components/thread/composer";
import { useProjectPromptHistory } from "@/hooks/queries/project-queries";
import { usePromptDraftController } from "@/hooks/usePromptDraftStorage";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import { useSteerActiveThreadOnEnter } from "@/hooks/useSteerActiveThreadOnEnter";
import { usePromptMentionTriggers } from "@/hooks/usePromptMentions";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";

type FollowUpDraft = ComposerDraftStore & AttachmentDraft;

export function PluginFollowUpComposer(props: FollowUpComposerProps) {
  const pluginId = useContext(PluginContext) ?? "unknown";
  const steerOnEnter = useSteerActiveThreadOnEnter();
  const controller = usePromptDraftController({
    kind: "plugin-follow-up",
    key: `${pluginId}/${props.draftKey ?? pluginId}`,
  });
  const draft = useMemo<FollowUpDraft>(
    () => ({
      storageKey: controller.storageKey,
      addAttachment: controller.addAttachment,
      getCurrent: controller.getCurrent,
      subscribeDraft: controller.subscribe,
      setDraft: controller.setDraft,
    }),
    [controller],
  );
  const threadKey = props.threadIds.join(",");
  const host = useMemo<PluginComposerHost>(
    () => ({
      scope: {
        kind: "threads",
        threadIds: threadKey.split(","),
        projectId: props.projectId,
        environmentId: props.environmentId,
      },
      textEffectKey: controller.storageKey,
      ...draft,
      focus: () => {},
      sendsOnEnter: true,
    }),
    [
      controller.storageKey,
      draft,
      props.environmentId,
      props.projectId,
      threadKey,
    ],
  );
  return (
    <FollowUpComposerBox
      {...props}
      host={host}
      draft={draft}
      steerOnEnter={steerOnEnter}
    />
  );
}

export function FollowUpComposerBox({
  host: providedHost,
  draft,
  projectId,
  environmentId,
  providerId,
  placeholder,
  submitLabel,
  destination,
  executionControls,
  steerable = false,
  autoFocus = false,
  onSubmit,
  steerOnEnter,
}: FollowUpComposerProps & {
  host: PluginComposerHost;
  draft: FollowUpDraft;
  steerOnEnter: boolean;
}) {
  const enterSteers = steerable && steerOnEnter;
  const promptBoxRef = useRef<PromptBoxHandle>(null);
  const focusDefault = useCallback(() => {
    promptBoxRef.current?.focusEnd();
    return promptBoxRef.current !== null;
  }, []);
  const host = useMemo<PluginComposerHost>(
    () => ({
      ...providedHost,
      focus: () => {
        promptBoxRef.current?.focusEnd();
      },
    }),
    [providedHost],
  );
  const scopeKey = composerScopeIdentity(providedHost.scope);
  const scopeThreadId =
    providedHost.scope.kind === "thread" ? providedHost.scope.threadId : null;
  const [layout, setLayout] = useState<ComposerView["layout"]>("expanded");
  const view = usePluginComposerStaticViewModel({
    scope: host.scope,
    layout,
    isRunning: false,
    isSubmitting: false,
  });
  const controller = useComposerExtensionController({
    host,
    view,
    draft: host,
    focusDefault,
  });
  const promptHistoryEnabled = usePromptHistoryEnabled();
  const { data: projectPromptHistory = [] } = useProjectPromptHistory(
    projectId ?? undefined,
    { enabled: promptHistoryEnabled && projectId !== null },
  );
  const history = useMemo(
    () => ({
      entries: promptHistoryEntriesToDrafts(projectPromptHistory),
      onSelectEntry: (entry: PromptDraftState) =>
        createCoreComposerActions(host).restoreDraft(entry),
      resetKey: scopeKey,
    }),
    [host, projectPromptHistory, scopeKey],
  );
  const mentionTriggers = usePromptMentionTriggers();
  const typeahead = useMemo<TypeaheadConfig>(
    () => ({
      mention: {
        triggers: mentionTriggers,
        source: { projectId: projectId ?? undefined, environmentId },
      },
      command: {
        source: {
          projectId: projectId ?? undefined,
          providerId: providerId ?? undefined,
          commandScope: "thread",
          skillsTriggers: [],
          threadProviderCommands: null,
          environmentId,
          threadId: scopeThreadId,
        },
      },
    }),
    [environmentId, mentionTriggers, projectId, providerId, scopeThreadId],
  );
  const uploads = useDraftAttachmentUploads({
    projectId: projectId ?? "",
    draft: projectId === null ? null : draft,
  });
  const attachments = useMemo<AttachmentsConfig | undefined>(
    () =>
      projectId === null
        ? undefined
        : {
            projectId,
            isAttaching: uploads.isAttachingFiles,
            pendingUploads: uploads.pendingUploads,
            error: uploads.attachmentError,
            onAttachFiles: uploads.handleAttachFiles,
            onUpdate: (update) => {
              const current = draft.getCurrent();
              draft.setDraft({
                ...current,
                attachments: update(current.attachments),
              });
            },
          },
    [
      draft,
      projectId,
      uploads.attachmentError,
      uploads.handleAttachFiles,
      uploads.isAttachingFiles,
      uploads.pendingUploads,
    ],
  );
  const submit = async (
    mode: FollowUpRequest["mode"],
    extras: ComposerSubmitExtras | undefined,
  ) => {
    const submitted = draft.getCurrent();
    if (isPromptDraftEmpty(submitted)) return;
    const request: FollowUpRequest = {
      input: promptDraftToInput(submitted),
      mode,
      ...(extras?.sendAt === undefined ? {} : { sendAt: extras.sendAt }),
      ...(extras?.pluginSubmission === undefined
        ? {}
        : { pluginSubmission: extras.pluginSubmission }),
    };
    draft.setDraft(emptyPromptDraftState());
    try {
      await onSubmit(request);
    } catch (error) {
      draft.setDraft(mergeUnsentPromptDraft(submitted, draft.getCurrent()));
      throw error;
    }
  };
  const voice = usePromptVoice(
    promptBoxRef,
    {
      ...host,
      submit: () =>
        submit(enterSteers ? "steer-if-active" : "queue-if-active", undefined),
    },
    scopeKey,
  );
  return (
    <ComposerExtensionHost
      controller={controller}
      defaultRenderer={
        <div data-promptbox-shell="" className="w-full">
          <div
            className={`mb-2 hidden gap-2 has-[>:not(:empty)]:grid ${PROMPT_STACK_TRACK_CLASS}`}
          >
            <ComposerBannersSlot ownerPlacement="before" />
          </div>
          <ComposerBox
            promptBoxRef={promptBoxRef}
            draft={draft}
            surface="thread"
            autoFocus={autoFocus}
            minHeight={96}
            placeholder={placeholder}
            history={history}
            voice={voice}
            typeahead={typeahead}
            mentionMenuPlacement="bottom"
            {...(attachments === undefined ? {} : { attachments })}
            destination={destination}
            executionControls={executionControls}
            onComposerLayoutChange={setLayout}
            onFocusCommand={controller.focus}
            submission={{
              ...(submitLabel === undefined ? {} : { title: submitLabel }),
              ...(steerable
                ? {
                    onModifierSubmit: (extras) =>
                      submit("steer-if-active", extras),
                    showModifierSubmitAction: true,
                    swapSubmitActions: enterSteers,
                  }
                : {}),
            }}
            onSubmit={(extras) => submit("queue-if-active", extras)}
          />
        </div>
      }
    />
  );
}
