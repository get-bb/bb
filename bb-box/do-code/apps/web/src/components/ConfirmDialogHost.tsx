import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
import { useEffect, useId, useState, useSyncExternalStore } from "react";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  registerConfirmDialogHost,
  respondToConfirmDialog,
  subscribeConfirmDialog,
} from "../confirmDialog";

type ConfirmationCopy = {
  readonly title: string;
  readonly description: string | null;
};

function resolveConfirmDialogCopy(message: string): ConfirmationCopy {
  const normalizedMessage = message.trim();
  const lines = normalizedMessage.split("\n");
  const questionLineIndex = lines.findIndex((line) =>
    line.trim().endsWith("?"),
  );

  if (questionLineIndex >= 0) {
    const title = lines[questionLineIndex]!.trim();
    const description = lines
      .filter((_, index) => index !== questionLineIndex)
      .join("\n")
      .trim();
    return { title, description: description || null };
  }

  const questionMarkIndex = normalizedMessage.indexOf("?");
  if (questionMarkIndex >= 0) {
    return {
      title: normalizedMessage.slice(0, questionMarkIndex + 1).trim(),
      description:
        normalizedMessage.slice(questionMarkIndex + 1).trim() || null,
    };
  }

  return {
    title: "Confirm action",
    description: normalizedMessage || "This action requires your confirmation.",
  };
}

export function ConfirmDialogHost() {
  const state = useSyncExternalStore(
    subscribeConfirmDialog,
    readConfirmDialogState,
    readConfirmDialogState,
  );

  useEffect(() => registerConfirmDialogHost(), []);

  const copy = resolveConfirmDialogCopy(
    state.status === "idle" ? "" : state.message,
  );
  const confirmVariant = state.status === "idle" ? "default" : state.variant;
  const option = state.status === "idle" ? undefined : state.option;
  // do-code: the box starts as each question asks, and is read when it is answered.
  const [checked, setChecked] = useState(false);
  const asked = state.status === "confirming" ? state : null;
  useEffect(() => {
    if (asked !== null) setChecked(asked.option?.checked ?? false);
  }, [asked]);
  const titleId = useId();
  const descriptionId = useId();
  // The dialog has no close-complete callback; let its exit play, then show the next question.
  useEffect(() => {
    if (state.status !== "closing") return;
    const timer = window.setTimeout(completeConfirmDialogClose, 150);
    return () => window.clearTimeout(timer);
  }, [state.status]);
  const onCancel = () => respondToConfirmDialog(false);
  const onConfirm = () =>
    respondToConfirmDialog(true, option !== undefined && checked);

  // Astryx's AlertDialog has no room for the option's checkbox, so this is its
  // composition: an alertdialog-role Dialog with the same layout.
  return (
    <Dialog
      isOpen={state.status === "confirming"}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      purpose="form"
      role="alertdialog"
      aria-labelledby={titleId}
      {...(copy.description ? { "aria-describedby": descriptionId } : {})}
    >
      <Layout
        content={
          <LayoutContent>
            <div className="flex flex-col gap-2">
              <Heading level={2} id={titleId}>
                {copy.title}
              </Heading>
              {copy.description ? (
                <Text
                  type="body"
                  color="secondary"
                  id={descriptionId}
                  className="whitespace-pre-line"
                >
                  {copy.description}
                </Text>
              ) : null}
              {option ? (
                <CheckboxInput
                  className="mt-2"
                  label={option.label}
                  value={checked}
                  onChange={setChecked}
                />
              ) : null}
            </div>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <div className="flex flex-wrap justify-end gap-2">
              <Button label="Cancel" variant="secondary" onClick={onCancel} />
              <Button
                label="Confirm"
                variant={
                  confirmVariant === "destructive" ? "destructive" : "primary"
                }
                onClick={onConfirm}
              />
            </div>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
