import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import {
  pullRequestLinkProject,
  resolveLinkPullRequestInput,
} from "~/model/pullRequestLinkInput";
import { useAtomValue } from "@effect/atom-react";
import {
  settlePromise,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import { useEffect, useRef, useState } from "react";

import { useProject, useThreadShell } from "~/state/entities";
import { usePullRequestLinking } from "~/hooks/usePullRequestLinking";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { Atom } from "effect/reactivity";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";

/**
 * Which thread has the link dialog open, set by whichever entry point asked (command palette,
 * pull-requests surface, detail panel) and rendered once by the chat view so the dialog outlives
 * a palette that closes the moment its command runs.
 */
const linkPullRequestDialogThreadAtom = Atom.make<ScopedThreadRef | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("pull-requests:link-dialog-thread"));

export function openLinkPullRequestDialog(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(linkPullRequestDialogThreadAtom, threadRef);
}

interface LinkPullRequestDialogProps {
  open: boolean;
  threadRef: ScopedThreadRef;
  /** The thread is known here, so its workspace's repository is what a bare number names. */
  hasThread: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LinkPullRequestDialogHost() {
  const threadRef = useAtomValue(linkPullRequestDialogThreadAtom);
  const thread = useThreadShell(threadRef);
  if (threadRef === null) return null;
  return (
    <LinkPullRequestDialog
      open
      threadRef={threadRef}
      hasThread={thread !== null}
      onOpenChange={(open) => {
        if (!open) appAtomRegistry.set(linkPullRequestDialogThreadAtom, null);
      }}
    />
  );
}

function LinkPullRequestDialog({
  open,
  threadRef,
  hasThread,
  onOpenChange,
}: LinkPullRequestDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [reference, setReference] = useState("");
  const [dirty, setDirty] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const project = useProject();
  const ownProject = pullRequestLinkProject(
    hasThread ? project?.repositoryIdentity : undefined,
  );
  const linking = usePullRequestLinking();
  const [pending, setPending] = useState(false);

  const [openSeen, setOpenSeen] = useState(open);
  if (openSeen !== open) {
    setOpenSeen(open);
    if (open) {
      setReference("");
      setDirty(false);
      setSubmitError(null);
    }
  }
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const resolved = resolveLinkPullRequestInput({
    reference,
    project: ownProject,
    hasProject: (reference) => linking.canLink(reference.url),
  });

  const submit = async () => {
    setDirty(true);
    if (resolved === null || "error" in resolved) return;
    setSubmitError(null);
    setPending(true);
    const result = await settlePromise(() =>
      linking.changeLink(threadRef, resolved.link.url, true),
    );
    setPending(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setSubmitError(
        error instanceof Error
          ? error.message
          : "Could not link the pull request.",
      );
      return;
    }
    onOpenChange(false);
  };

  const validation = !dirty
    ? null
    : reference.trim().length === 0
      ? "Paste a pull request URL or enter 123 / #123."
      : resolved === null
        ? "Use a pull request URL, 123, or #123."
        : "error" in resolved
          ? resolved.error
          : null;

  const close = (next: boolean) => (pending ? undefined : onOpenChange(next));
  const message = validation ?? submitError;

  return (
    <Dialog isOpen={open} onOpenChange={close} purpose="form" width={560}>
      <Layout
        header={
          <DialogHeader
            title="Link pull request"
            subtitle="Attach a pull request to this thread by its URL, or by its number for this thread's repository."
            onOpenChange={close}
          />
        }
        content={
          <LayoutContent>
            <div className="flex flex-col gap-2">
              <TextInput
                ref={inputRef}
                label="Pull request"
                isLabelHidden
                placeholder="Pull request URL or #42"
                value={reference}
                onChange={(value) => {
                  setDirty(true);
                  setReference(value);
                }}
                onEnter={() => void submit()}
                {...(message
                  ? { status: { type: "error" as const, message } }
                  : {})}
                statusVariant="detached"
              />
              {resolved !== null && "link" in resolved ? (
                <Text type="supporting" color="secondary" maxLines={1}>
                  {resolved.link.host}/{resolved.link.repository} #
                  {resolved.link.number}
                </Text>
              ) : null}
            </div>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <div className="flex justify-end gap-2">
              <Button
                label="Cancel"
                variant="secondary"
                size="sm"
                onClick={() => onOpenChange(false)}
                isDisabled={pending}
              />
              <Button
                label="Link"
                variant="primary"
                size="sm"
                isLoading={pending}
                onClick={() => void submit()}
                isDisabled={resolved === null || "error" in resolved}
              />
            </div>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
