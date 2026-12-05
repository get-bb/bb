/**
 * Agents' own: the two ways of signing in to a model provider, each in a dialog. A key is
 * typed once and sent; a subscription is a flow the server leads, one step at a time
 * (`plugins/model-access/contract.ts`): a page to open and a code to paste back, a device code
 * to enter at the provider and wait on, or a choice among options.
 */
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { Spinner } from "@astryxdesign/core/Spinner";
import { TextInput } from "@astryxdesign/core/TextInput";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "~/lib/icons";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { api, errorMessage } from "./api";
import { signInAnswer } from "./ModelSignInsModel";
import { TaskDialog } from "./settingsDialog";

export type ModelSignInScope = "personal" | "workspace";
export type ModelSignInKind = "subscription" | "key";

/** Whose sign-ins: the caller's own, or the workspace's. Sent with every operation. */
export interface ModelSignInHolder {
  readonly scope: ModelSignInScope;
}

export interface ModelSignIn {
  readonly provider: string;
  /** Which of the holder's accounts with the provider: a holder may have several. */
  readonly accountId: string;
  /** What the account is called: "Work Max". The provider's name where nobody said. */
  readonly label: string;
  /** The account the holder's threads use where they chose none. */
  readonly default: boolean;
  readonly name: string;
  readonly kind: ModelSignInKind;
  readonly subscription: boolean;
  readonly scope: ModelSignInScope;
  readonly by: { readonly id: string | null; readonly name: string };
  readonly at: number;
  readonly expiresAt?: number;
  readonly models: number;
}

export interface ModelProviderMethod {
  readonly kind: ModelSignInKind;
  readonly label: string;
  readonly subscription: boolean;
}

export interface ModelProvider {
  readonly id: string;
  readonly name: string;
  readonly featured: boolean;
  readonly methods: ReadonlyArray<ModelProviderMethod>;
}

/** Where a sign-in under way stands; see `StepShape` in the contract. */
export interface ModelSignInStep {
  readonly id: string;
  readonly rev: number;
  readonly provider: string;
  readonly kind: ModelSignInKind;
  readonly status: "waiting" | "done" | "failed" | "cancelled";
  readonly prompt: {
    readonly id: string;
    readonly type: "text" | "secret" | "select" | "manual_code";
    readonly message: string;
    /** The server takes an empty answer to this one: "blank for github.com". */
    readonly allowEmpty?: boolean;
    readonly placeholder?: string;
    readonly options?: ReadonlyArray<{
      readonly id: string;
      readonly label: string;
      readonly description?: string;
    }>;
  } | null;
  /** `instructions` is what the provider says beside its link, worded by the server for a page. */
  readonly authUrl: {
    readonly url: string;
    readonly instructions?: string;
  } | null;
  readonly deviceCode: {
    readonly userCode: string;
    readonly verificationUri: string;
    readonly expiresAt?: number;
  } | null;
  readonly progress: string | null;
  readonly notes: ReadonlyArray<{
    readonly message: string;
    readonly links?: ReadonlyArray<{
      readonly url: string;
      readonly label?: string;
    }>;
  }>;
  readonly error: string | null;
  readonly signIn?: ModelSignIn;
}

/** Who a sign-in's usage is billed to and whose threads use it, in one sentence. */
export function usageSentence(scope: ModelSignInScope): string {
  return scope === "personal"
    ? "Threads you start use it, and what they use is billed to this subscription or key."
    : "Threads of every member of the workspace use it, and what they use is billed to this subscription or key.";
}

function DialogError({ children }: { readonly children: string | null }) {
  if (children === null || children === "") return null;
  return (
    <p
      role="alert"
      className="text-(length:--text-body-size) text-destructive-foreground"
    >
      {children}
    </p>
  );
}

/** Sign in with a key: typed into a password field, sent once, never shown again. */
export function ModelKeyDialog({
  provider,
  method,
  holder,
  onClose,
  onDone,
}: {
  readonly provider: ModelProvider;
  readonly method: ModelProviderMethod;
  readonly holder: ModelSignInHolder;
  readonly onClose: () => void;
  readonly onDone: (signIn: ModelSignIn) => void;
}) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { signIn } = await api.put<{ signIn: ModelSignIn }>(
        "/model-access/sign-ins/key",
        {
          ...holder,
          provider: provider.id,
          key: key.trim(),
        },
      );
      onDone(signIn);
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  };

  return (
    <TaskDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title={`Use a key for ${provider.name}`}
      subtitle={`${usageSentence(holder.scope)} The key is stored encrypted and is never shown again.`}
      onSubmit={() => {
        if (key.trim().length > 0 && !saving) void save();
      }}
      footer={
        <>
          <Button
            variant="ghost"
            label="Cancel"
            isDisabled={saving}
            onClick={onClose}
          />
          <Button
            type="submit"
            variant="primary"
            label="Save key"
            isLoading={saving}
            isDisabled={key.trim().length === 0}
          />
        </>
      }
    >
      <TextInput
        type="password"
        label={method.label}
        hasAutoFocus
        autoComplete="off"
        hasSpellCheck={false}
        placeholder="Paste the key"
        value={key}
        onChange={setKey}
      />
      <DialogError>{error}</DialogError>
    </TaskDialog>
  );
}

function CopyCodeButton({ code }: { readonly code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      label={copied ? "Copied" : "Copy"}
      icon={
        copied ? (
          <CheckIcon className="size-4" />
        ) : (
          <CopyIcon className="size-4" />
        )
      }
      onClick={() => {
        void navigator.clipboard?.writeText(code).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    />
  );
}

const LONG_POLL_MS = 20_000;

/** Sign in with the provider's own sign-in: draws whatever step the server says comes next. */
export function ModelSignInFlowDialog({
  provider,
  method,
  holder,
  onClose,
  onDone,
}: {
  readonly provider: ModelProvider;
  readonly method: ModelProviderMethod;
  readonly holder: ModelSignInHolder;
  readonly onClose: () => void;
  readonly onDone: (signIn: ModelSignIn | undefined) => void;
}) {
  const [step, setStep] = useState<ModelSignInStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [answer, setAnswer] = useState("");
  const holderRef = useRef(holder);
  const doneRef = useRef(onDone);
  // Kept current after each render, before any effect below reads them.
  useLayoutEffect(() => {
    holderRef.current = holder;
    doneRef.current = onDone;
  });

  const start = useCallback(async () => {
    setBusy(true);
    setError(null);
    setAnswer("");
    try {
      const { step: first } = await api.post<{ step: ModelSignInStep }>(
        "/model-access/sign-ins/start",
        { ...holderRef.current, provider: provider.id, kind: method.kind },
      );
      setStep(first);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  }, [provider.id, method.kind]);

  useEffect(() => {
    void start();
  }, [start]);

  // While the sign-in waits (on the person, or on the provider), ask where it stands: the
  // server holds each answer until something moves.
  const stepId = step?.id;
  const rev = step?.rev;
  const waiting = step?.status === "waiting";
  useEffect(() => {
    if (!waiting || stepId === undefined || rev === undefined) return;
    const controller = new AbortController();
    let stopped = false;
    const poll = async () => {
      let known = rev;
      while (!stopped) {
        try {
          const { step: next } = await api.get<{
            step: ModelSignInStep | null;
          }>("/model-access/sign-ins/step", {
            query: {
              ...holderRef.current,
              provider: provider.id,
              rev: known,
              wait: LONG_POLL_MS,
            },
            signal: controller.signal,
          });
          if (stopped) return;
          if (next === null || next.id !== stepId) return;
          if (next.rev !== known) {
            known = next.rev;
            setStep((current) =>
              current !== null &&
              current.id === next.id &&
              current.rev < next.rev
                ? next
                : current,
            );
            if (next.status !== "waiting") return;
          }
        } catch (cause) {
          if (stopped) return;
          setError(errorMessage(cause));
          return;
        }
      }
    };
    void poll();
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [waiting, stepId, rev, provider.id]);

  const status = step?.status;
  const signedIn = step?.signIn;
  useEffect(() => {
    if (status === "done") doneRef.current(signedIn);
  }, [status, signedIn]);

  // A sign-in left waiting holds a place on the server: give it up when the dialog goes,
  // however it goes (Cancel, Escape, or leaving the page).
  const waitingRef = useRef(false);
  useLayoutEffect(() => {
    waitingRef.current = status === "waiting";
  });
  useEffect(
    () => () => {
      if (!waitingRef.current) return;
      api
        .post("/model-access/sign-ins/cancel", {
          ...holderRef.current,
          provider: provider.id,
        })
        .catch(() => undefined);
    },
    [provider.id],
  );

  const complete = async (code: string) => {
    if (step === null || step.prompt === null) return;
    setBusy(true);
    setError(null);
    try {
      const { step: next } = await api.post<{ step: ModelSignInStep }>(
        "/model-access/sign-ins/complete",
        { ...holder, provider: provider.id, code, promptId: step.prompt.id },
      );
      setAnswer("");
      setStep(next);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const prompt = step?.status === "waiting" ? step.prompt : null;
  const failed = step?.status === "failed";
  const answered = signInAnswer(prompt, answer);

  return (
    <TaskDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      data-agents-sign-in-flow={step?.status ?? "starting"}
      title={`Sign in to ${provider.name}`}
      subtitle={`${method.label}. ${usageSentence(holder.scope)}`}
      footer={
        <>
          <Button
            variant="ghost"
            label={failed ? "Close" : "Cancel"}
            onClick={onClose}
          />
          {failed || (step === null && !busy) ? (
            <Button
              variant="primary"
              label="Start again"
              isDisabled={busy}
              onClick={() => void start()}
            />
          ) : null}
        </>
      }
    >
      <div className="grid gap-4 text-(length:--text-body-size)">
        {step === null && busy ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner size="sm" /> Starting the sign-in
          </p>
        ) : null}

        {step?.status === "waiting" && step.authUrl !== null ? (
          <div className="grid justify-items-start gap-2">
            <p
              className="text-muted-foreground"
              data-agents-sign-in-instructions
            >
              {step.authUrl.instructions ??
                `Open ${provider.name}'s sign-in page and follow it to the end.`}
            </p>
            <Button
              label="Open the sign-in page"
              href={step.authUrl.url}
              target="_blank"
              rel="noreferrer noopener"
              endContent={<ExternalLinkIcon aria-hidden className="size-4" />}
            />
          </div>
        ) : null}

        {step?.status === "waiting" && step.deviceCode !== null ? (
          <div className="grid gap-2">
            <p className="text-muted-foreground">
              Enter this code at{" "}
              <Link
                href={step.deviceCode.verificationUri}
                target="_blank"
                rel="noreferrer noopener"
              >
                {step.deviceCode.verificationUri}
                <ExternalLinkIcon
                  aria-hidden
                  className="ml-0.5 inline size-3"
                />
              </Link>
            </p>
            <div className="flex items-center gap-3">
              <code
                className="rounded-lg border border-border bg-muted px-3 py-1.5 font-mono text-lg tracking-widest text-foreground"
                data-agents-device-code
              >
                {step.deviceCode.userCode}
              </code>
              <CopyCodeButton code={step.deviceCode.userCode} />
            </div>
            {prompt === null ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Spinner size="sm" /> Waiting for you to approve it there
              </p>
            ) : null}
          </div>
        ) : null}

        {step?.notes.map((note) => (
          <p key={note.message} className="text-muted-foreground">
            {note.message}
            {note.links?.map((link) => (
              <span key={link.url}>
                {" "}
                <Link href={link.url} target="_blank" rel="noreferrer noopener">
                  {link.label ?? link.url}
                  <ExternalLinkIcon
                    aria-hidden
                    className="ml-0.5 inline size-3"
                  />
                </Link>
              </span>
            ))}
          </p>
        ))}

        {prompt !== null && prompt.type === "select" ? (
          <div className="grid gap-2" role="group" aria-label={prompt.message}>
            <p className="font-medium text-foreground">{prompt.message}</p>
            <div className="rounded-lg border border-border">
              <List hasDividers>
                {(prompt.options ?? []).map((option) => (
                  <ListItem
                    key={option.id}
                    label={option.label}
                    {...(option.description
                      ? { description: option.description }
                      : {})}
                    isDisabled={busy}
                    onClick={() => void complete(option.id)}
                  />
                ))}
              </List>
            </div>
          </div>
        ) : null}

        {prompt !== null && prompt.type !== "select" ? (
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (answered !== null && !busy) void complete(answered);
            }}
          >
            <TextInput
              // A key is hidden as it is typed. A code from the provider's page is good once, for
              // this sign-in only, and is easier to paste right when it can be seen.
              type={prompt.type === "secret" ? "password" : "text"}
              label={prompt.message}
              containerClassName="min-w-0 flex-1"
              autoComplete="off"
              hasSpellCheck={false}
              placeholder={prompt.placeholder ?? ""}
              value={answer}
              onChange={setAnswer}
            />
            <Button
              type="submit"
              variant="primary"
              label="Continue"
              isLoading={busy}
              isDisabled={answered === null}
            />
          </form>
        ) : null}

        {step?.status === "waiting" && step.progress !== null ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner size="sm" /> {step.progress}
          </p>
        ) : null}

        {failed ? (
          <DialogError>
            {`The sign-in did not finish: ${step?.error ?? "the provider gave no reason"}.`}
          </DialogError>
        ) : (
          <DialogError>{error ?? step?.error ?? null}</DialogError>
        )}
      </div>
    </TaskDialog>
  );
}
