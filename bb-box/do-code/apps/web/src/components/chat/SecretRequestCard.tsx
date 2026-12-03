import {
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestNames,
  type SecretRequestItem,
} from "~/model/secretRequest";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "~/model/state/atomCommand";
import type { OrchestrationV2ProjectedTurnItem } from "@do-code/shared/types";
import { CheckIcon, LockIcon, MinusIcon, ShieldCheckIcon } from "~/lib/icons";
import { useId, useRef, useState, type FormEvent } from "react";

import { accessOf, usePeople } from "../docode/people/store";
import { typedSecrets } from "../docode/secrets/secretRequestModel";
import { requestAnswers } from "../../state/threadCommands";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { TextInput } from "@astryxdesign/core/TextInput";
import { WorkLogRow } from "./WorkLog";

export function SecretRequestCard(props: {
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const people = usePeople();
  const threadId = String(item.threadId);
  const names = secretRequestNames(item);
  const display = secretRequestDisplay(item, props.visibility);
  // As approvals are for a reader, whose composer is not mounted: asked, and not theirs to answer.
  const readOnly = display.kind === "pending" && accessOf(people, threadId) === "read";
  if (display.kind !== "pending" || readOnly || names.length === 0) {
    const Icon =
      display.kind === "answered"
        ? display.outcome === "saved"
          ? CheckIcon
          : MinusIcon
        : LockIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        {...(readOnly ? { "data-secret-request": "read-only" } : {})}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {names.join(", ") || "Secret"} ·{" "}
            {readOnly
              ? "Waiting for someone who can write in this thread"
              : display.kind === "pending"
                ? "Waiting for an answer"
                : display.label}
          </>
        }
      />
    );
  }
  // Only the owner's are kept: a thread not listed yet is the signed-in person's own.
  const thread = people.threads.get(threadId);
  const owner =
    thread === undefined ||
    (people.me !== undefined && people.me !== null && thread.ownerId === people.me.id);
  return <SecretRequestForm item={item} names={names} offerKeep={owner && item.keep} />;
}

function SecretRequestForm(props: {
  readonly item: SecretRequestItem;
  readonly names: ReadonlyArray<string>;
  readonly offerKeep: boolean;
}) {
  const { item, names } = props;
  const formId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(requestAnswers.answerSecret, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [keep, setKeep] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const values = typedSecrets(names, typed);

  const send = async (reply: "save" | "decline") => {
    if (reply === "save" && values === null) return;
    if (inFlight.current) return;
    const input = {
      threadId: item.threadId,
      turnItemId: item.id,
      answer:
        reply === "decline" || values === null
          ? ({ type: "decline" } as const)
          : ({
              type: "save",
              values,
              ...(props.offerKeep ? { keep } : {}),
            } as const),
    };
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer(input).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      // The card switches to its answered row once the item updates.
      setTyped({});
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(secretRequestFailureMessage(squashAtomCommandFailure(result)));
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send("save");
  };
  const inputId = (name: string) => `${formId}-${name}`;

  return (
    <form
      data-v2-item-type={item.type}
      data-secret-request="pending"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
      onSubmit={onSubmit}
      autoComplete="off"
      // A click anywhere on the card targets its first field, so a paste that follows lands
      // here rather than with the composer.
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (event.target.closest("input, button, a, label")) return;
        document.getElementById(inputId(names[0]!))?.focus();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">
          The agent asks for {names.length === 1 ? "a secret" : `${names.length} secrets`}
        </p>
        {item.purpose === "" ? null : (
          <p className="text-sm text-muted-foreground">{item.purpose}</p>
        )}
        {item.file === null ? null : (
          <p className="break-all text-xs text-muted-foreground">
            Saved to {item.file}
            {item.machine === null ? "" : ` on ${item.machine}`}
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        {item.fields.map(({ name, description }) => (
          <TextInput
            key={name}
            id={inputId(name)}
            label={name}
            {...(description === "" ? {} : { description })}
            // Masked text rather than a password field: browsers offer to save any
            // submitted password, and this is not a login.
            type="text"
            controlClassName="font-mono [&_input]:[-webkit-text-security:disc]"
            autoComplete="off"
            autoCapitalize="off"
            hasAutoCorrect={false}
            hasSpellCheck={false}
            // Password managers otherwise offer to save or fill this field.
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            placeholder="Paste the value"
            value={typed[name] ?? ""}
            isDisabled={submitting}
            aria-invalid={error !== null || undefined}
            aria-describedby={error !== null ? `${privacyId} ${errorId}` : privacyId}
            onChange={(value) => setTyped((current) => ({ ...current, [name]: value }))}
          />
        ))}
      </div>
      {props.offerKeep ? (
        <CheckboxInput
          label="Keep in my credentials"
          description="Given to my sandboxes from now on"
          value={keep}
          isDisabled={submitting}
          onChange={(checked) => setKeep(checked)}
        />
      ) : null}
      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          Not shown to the agent or kept in the conversation
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            label="Don't give it"
            size="sm"
            variant="ghost"
            isDisabled={submitting}
            onClick={() => void send("decline")}
          />
          <Button
            label="Save securely"
            type="submit"
            size="sm"
            variant="primary"
            isDisabled={submitting || values === null}
          />
        </div>
      </div>
    </form>
  );
}
