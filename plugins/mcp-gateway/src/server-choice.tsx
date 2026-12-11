import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

export interface ServerOptionView {
  url: string;
  label: string;
}

export interface ServerChoiceView {
  message: string;
  options: ServerOptionView[];
  current: string | null;
  previous: ServerOptionView | null;
  resourceName: string | null;
}

export function firstPick(choice: ServerChoiceView): string | null {
  const [only] = choice.options;
  return (
    choice.current ??
    (choice.options.length === 1 && only !== undefined ? only.url : null)
  );
}

export function ServerChoice({
  id,
  choice,
  value,
  disabled,
  onChange,
}: {
  id: string;
  choice: ServerChoiceView;
  value: string | null;
  disabled: boolean;
  onChange(url: string): void;
}) {
  return (
    <div className="space-y-2">
      <p className="break-words text-xs text-muted-foreground">
        {choice.message}
      </p>
      {choice.resourceName === null ? null : (
        <p className="break-words text-xs text-muted-foreground">
          {choice.resourceName} lists:
        </p>
      )}
      <RadioGroup
        aria-label="Authorization server"
        className="space-y-1.5"
        value={value ?? ""}
        disabled={disabled}
        onValueChange={onChange}
      >
        {choice.options.map((option, index) => (
          <div key={option.url} className="flex min-w-0 items-start gap-2">
            <RadioGroupItem
              id={`${id}-${index}`}
              value={option.url}
              className="mt-0.5"
            />
            <Label
              htmlFor={`${id}-${index}`}
              className="min-w-0 break-all font-mono text-xs font-normal"
            >
              {option.label}
              {option.url === choice.current ? (
                <span className="font-sans text-muted-foreground">
                  {" "}
                  · in use
                </span>
              ) : null}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
