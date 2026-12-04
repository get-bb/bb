import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Refusal } from "./page.tsx";

/**
 * The question asked before something is done that cannot be undone (removing a person, a
 * computer), as Do Code's pages ask it. `onConfirm` is the doing: while it runs the button is
 * busy and the dialog stays; once it is done the dialog closes; if it fails, its message is
 * said in the dialog, which stays open to be tried again or cancelled.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  action,
  tone = "destructive",
  onConfirm,
  onClose,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: ReactNode;
  /** The button's word ("Remove"). */
  readonly action: string;
  readonly tone?: "destructive" | "default";
  readonly onConfirm: () => Promise<unknown>;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (open) setRefusal(undefined);
  }, [open]);
  const close = () => {
    if (!busy) onClose();
  };
  const confirm = () => {
    setBusy(true);
    setRefusal(undefined);
    onConfirm().then(
      () => {
        setBusy(false);
        onClose();
      },
      (failure: unknown) => {
        setBusy(false);
        setRefusal(
          failure instanceof Error ? failure.message : "Something went wrong.",
        );
      },
    );
  };
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      width={420}
      purpose="form"
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <div className="bbx-confirm">
        <div className="bbx-confirm-text">
          <Heading level={2} id={titleId}>
            {title}
          </Heading>
          <Text type="body" color="secondary" id={descriptionId}>
            {description}
          </Text>
          {refusal !== undefined && <Refusal>{refusal}</Refusal>}
        </div>
        <div className="bbx-confirm-actions">
          <Button
            variant="ghost"
            label="Cancel"
            isDisabled={busy}
            onClick={close}
            data-autofocus
          />
          <Button
            variant={tone === "destructive" ? "destructive" : "primary"}
            label={action}
            isLoading={busy}
            onClick={confirm}
          />
        </div>
      </div>
    </Dialog>
  );
}
