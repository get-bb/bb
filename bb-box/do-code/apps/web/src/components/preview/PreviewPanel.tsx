"use client";

import { DoCodePreviewFrame } from "./DoCodePreview";
import {
  AuthPreviewOperateScope,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
} from "@do-code/shared/types";

import type { ComposerImageAttachment } from "~/composerDraftStore";
import { useEnvironmentScope } from "~/state/session";

import { PreviewPanelShell, type PreviewPanelMode } from "./PreviewPanelShell";

interface Props {
  mode: PreviewPanelMode;
  threadRef: ScopedThreadRef;
  tabId?: string | null;
  configuredUrls?: ReadonlyArray<string> | undefined;
  visible: boolean;
  onSendAnnotation?: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
}

export function PreviewPanel({
  mode,
  threadRef,
  tabId,
  configuredUrls,
  visible,
  onSendAnnotation,
}: Props) {
  const canOperatePreview = useEnvironmentScope(AuthPreviewOperateScope);
  // do-code: no desktop or server browser here; frame what the thread tracked as a preview.
  if (canOperatePreview) {
    return (
      <PreviewPanelShell mode={mode}>
        <DoCodePreviewFrame threadId={threadRef.threadId} />
      </PreviewPanelShell>
    );
  }
  return (
    <PreviewPanelShell mode={mode}>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="max-w-sm text-sm text-muted-foreground">
          Pair this client again with preview access to control browser previews.
        </p>
      </div>
    </PreviewPanelShell>
  );
}
