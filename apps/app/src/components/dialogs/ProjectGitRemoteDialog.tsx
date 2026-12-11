import { useId, useState, type FormEvent } from "react";
import {
  getGitRemoteUrlValidationMessage,
  normalizeGitRemoteUrlInput,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Input } from "@bb/shared-ui/input";

export interface ProjectGitRemoteDialogTarget {
  id: string;
  currentGitRemoteUrl: string | null;
}

export interface ProjectGitRemoteDialogProps {
  target: ProjectGitRemoteDialogTarget | null;
  pending: boolean;
  errorMessage: string | null;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
  onSave: (projectId: string, gitRemoteUrl: string | null) => void;
}

export function ProjectGitRemoteDialog({
  target,
  pending,
  errorMessage,
  onOpenChange,
  onEdit,
  onSave,
}: ProjectGitRemoteDialogProps) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && pending) return;
        onOpenChange(open);
      }}
    >
      <DialogContent>
        {target ? (
          <ProjectGitRemoteDialogContent
            key={target.id}
            target={target}
            pending={pending}
            errorMessage={errorMessage}
            onCancel={() => onOpenChange(false)}
            onEdit={onEdit}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

interface ProjectGitRemoteDialogContentProps {
  target: ProjectGitRemoteDialogTarget;
  pending: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onEdit: () => void;
  onSave: (projectId: string, gitRemoteUrl: string | null) => void;
}

export function ProjectGitRemoteDialogContent({
  target,
  pending,
  errorMessage,
  onCancel,
  onEdit,
  onSave,
}: ProjectGitRemoteDialogContentProps) {
  const inputId = useId();
  const messageId = useId();
  const [draft, setDraft] = useState(target.currentGitRemoteUrl ?? "");
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const gitRemoteUrl = normalizeGitRemoteUrlInput(draft);
    const message = getGitRemoteUrlValidationMessage(gitRemoteUrl);
    if (message !== null) {
      setValidationMessage(message);
      return;
    }
    if (gitRemoteUrl === target.currentGitRemoteUrl) {
      onCancel();
      return;
    }
    onSave(target.id, gitRemoteUrl);
  };

  const message = validationMessage ?? errorMessage;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit Git remote</DialogTitle>
        <DialogDescription>
          bb clones this repository when it sets up the project on another
          machine. Existing checkouts and their origin remotes stay as they are.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Input
            id={inputId}
            aria-label="Git remote URL"
            aria-invalid={message !== null}
            aria-describedby={message !== null ? messageId : undefined}
            className="font-mono text-xs"
            placeholder="git@github.com:org/repo.git"
            value={draft}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={pending}
            onChange={(event) => {
              setDraft(event.target.value);
              setValidationMessage(null);
              onEdit();
            }}
          />
          {message !== null ? (
            <p
              id={messageId}
              className="whitespace-pre-wrap break-words text-sm text-destructive"
            >
              {message}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          {target.currentGitRemoteUrl !== null ? (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive sm:mr-auto"
              disabled={pending}
              onClick={() => onSave(target.id, null)}
            >
              Remove remote
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Save
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
