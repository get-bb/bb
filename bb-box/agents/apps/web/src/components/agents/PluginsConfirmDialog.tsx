/**
 * Agents' own: the question a page asks before it removes or installs something. The button
 * that goes through with it carries the action's own name ("Revoke", "Uninstall", "Install"),
 * and a refusal from the server is shown in the dialog, which stays open.
 *
 * Astryx's `AlertDialog` takes a plain string and has no place for that refusal, so this is the
 * same shape built on `Dialog`: an `alertdialog` with a heading, the consequence, and Cancel
 * beside the action, Cancel focused first.
 */
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useId, useState, type ReactNode } from "react";

import { errorMessage } from "./api";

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
  /** The word on the button that does it. */
  readonly action: string;
  /** Destructive for what removes something; default for what adds (installing). */
  readonly tone?: "destructive" | "default";
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The question stays as it was asked while the dialog closes, when the thing it named is
  // already gone.
  const [kept, setKept] = useState({ title, description, action });
  if (
    open &&
    (kept.title !== title ||
      kept.description !== description ||
      kept.action !== action)
  ) {
    setKept({ title, description, action });
  }
  const asked = open ? { title, description, action } : kept;
  return (
    <ConfirmDialogFrame
      open={open}
      title={asked.title}
      description={asked.description}
      action={asked.action}
      tone={tone}
      busy={busy}
      error={error}
      onClose={() => {
        setError(null);
        onClose();
      }}
      onAction={() => {
        setBusy(true);
        setError(null);
        onConfirm().then(
          () => {
            setBusy(false);
            onClose();
          },
          (cause: unknown) => {
            setBusy(false);
            setError(errorMessage(cause));
          },
        );
      }}
    />
  );
}

/** The dialog itself, for a page that keeps its own busy state and refusal. */
export function ConfirmDialogFrame({
  open,
  title,
  description,
  action,
  tone = "destructive",
  busy,
  error,
  onAction,
  onClose,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly action: string;
  readonly tone?: "destructive" | "default";
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAction: () => void;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const close = () => {
    if (!busy) onClose();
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
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Heading level={2} id={titleId}>
            {title}
          </Heading>
          <Text type="body" color="secondary" id={descriptionId}>
            {description}
          </Text>
          {error === null ? null : (
            <p
              role="alert"
              className="text-(length:--text-body-size) text-destructive-foreground"
            >
              {error}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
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
            onClick={onAction}
          />
        </div>
      </div>
    </Dialog>
  );
}
