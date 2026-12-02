import { capitalize } from "@bb/thread-view";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@bb/shared-ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Input } from "@bb/shared-ui/input";
import { useNameValidation } from "@bb/shared-ui/rename-dialog";
import { getUiLocale } from "@/lib/ui-i18n";

interface RenameDialogContentProps {
  entityLabel: string;
  initialName: string;
  pending: boolean;
  autoCapitalize: "words" | "sentences";
  onRename: (name: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function RenameDialogContent({
  entityLabel,
  initialName,
  pending,
  autoCapitalize,
  onRename,
  inputRef,
}: RenameDialogContentProps) {
  const inputId = useId();
  const [nextName, setNextName] = useState(initialName);
  const { validationMessage, validate, clearMessage } = useNameValidation({
    emptyMessage: `${capitalize(entityLabel)} name cannot be empty.`,
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;

    const trimmedName = validate(nextName);
    if (trimmedName === null) return;

    onRename(trimmedName);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {getUiLocale() === "ja"
            ? `${entityLabel === "project" ? "プロジェクト" : "スレッド"}の名前を変更`
            : `Rename ${entityLabel}`}
        </DialogTitle>
        <DialogDescription>
          {getUiLocale() === "ja"
            ? `この${entityLabel === "project" ? "プロジェクト" : "スレッド"}の新しい名前を入力してください。`
            : `Choose a new name for this ${entityLabel}.`}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Input
            ref={inputRef}
            id={inputId}
            aria-label={
              getUiLocale() === "ja"
                ? `${entityLabel === "project" ? "プロジェクト" : "スレッド"}の名前`
                : `${capitalize(entityLabel)} name`
            }
            value={nextName}
            autoCapitalize={autoCapitalize}
            autoCorrect="off"
            spellCheck={false}
            disabled={pending}
            onChange={(event) => {
              setNextName(event.target.value);
              clearMessage();
            }}
          />
          {validationMessage ? (
            <p className="text-sm text-destructive">{validationMessage}</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="submit" disabled={pending}>
            {getUiLocale() === "ja"
              ? `${entityLabel === "project" ? "プロジェクト" : "スレッド"}の名前を変更`
              : `Rename ${entityLabel}`}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
