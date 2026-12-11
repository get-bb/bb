import { useState } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { secretValueSchemaFor } from "./cards.js";
import type { SecretDisplay } from "./cards.js";

export { keyPlaceholder } from "./cards.js";

export function keyProblem(
  name: string,
  value: string,
  display?: SecretDisplay,
): string | null {
  const checked = secretValueSchemaFor(display).safeParse(value);
  return checked.success
    ? null
    : `${name}: ${checked.error.issues[0]?.message ?? "enter a value"}`;
}

export function KeyField({
  id,
  name,
  hideLabel,
  description,
  placeholder,
  value,
  disabled,
  onChange,
}: {
  id: string;
  name: string;
  hideLabel: boolean;
  description: string | null;
  placeholder: string | null;
  value: string;
  disabled: boolean;
  onChange(value: string): void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="min-w-0 space-y-1.5">
      <Label
        htmlFor={id}
        className={hideLabel ? "sr-only" : "font-mono text-xs font-semibold"}
      >
        {name}
      </Label>
      {description === null ? null : (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      <div className="relative">
        <Input
          id={id}
          name={name}
          type={shown ? "text" : "password"}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder ?? undefined}
          className="pr-10 font-mono"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
          aria-label={`${shown ? "Hide" : "Show"} ${name}`}
          aria-pressed={shown}
          disabled={disabled}
          onClick={() => setShown((current) => !current)}
        >
          <Icon name={shown ? "EyeOff" : "Eye"} className="size-4" />
        </Button>
      </div>
    </div>
  );
}

export function KeyArea({
  id,
  name,
  hideLabel,
  description,
  placeholder,
  value,
  disabled,
  onChange,
}: {
  id: string;
  name: string;
  hideLabel: boolean;
  description: string | null;
  placeholder: string | null;
  value: string;
  disabled: boolean;
  onChange(value: string): void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="min-w-0 space-y-1.5">
      <Label
        htmlFor={id}
        className={hideLabel ? "sr-only" : "font-mono text-xs font-semibold"}
      >
        {name}
      </Label>
      {description === null ? null : (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      <div className="relative">
        <Textarea
          id={id}
          name={name}
          rows={5}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          data-masked={shown ? undefined : "true"}
          placeholder={placeholder ?? undefined}
          className={
            shown
              ? "resize-y pr-10 font-mono text-xs"
              : "resize-y pr-10 font-mono text-xs [-webkit-text-security:disc]"
          }
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="absolute right-1 top-1 size-7 text-muted-foreground"
          aria-label={`${shown ? "Hide" : "Show"} ${name}`}
          aria-pressed={shown}
          disabled={disabled}
          onClick={() => setShown((current) => !current)}
        >
          <Icon name={shown ? "EyeOff" : "Eye"} className="size-4" />
        </Button>
      </div>
    </div>
  );
}
