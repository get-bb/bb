import { useCallback, useEffect, useRef, useState } from "react";
import {
  UrlLink,
  experimental_useExperiment as useExperiment,
  experimental_useRpcQuery as useRpcQuery,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@bb/shared-ui/settings-section";
import { EXPERIMENT_KEY } from "./src/declaration.js";
import {
  signInsRpcContract,
  type SignInProvider,
  type SignInStepView,
} from "./src/sign-ins/contract.js";

const STEP_WAIT_MS = 20_000;
const RETRY_MS = 2_000;

type Rpc = ReturnType<typeof useRpc<typeof signInsRpcContract>>;
type Kind = "subscription" | "key";
type Timer = ReturnType<typeof setTimeout> | undefined;
type Open =
  | { provider: string; what: "subscription" }
  | { provider: string; what: "key" }
  | { provider: string; what: "sign-out" }
  | null;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeSignIn(provider: SignInProvider): string {
  const signIn = provider.signIn;
  if (signIn === null) {
    return "Not signed in";
  }
  const how =
    signIn.kind === "key"
      ? "Signed in with an API key"
      : signIn.subscription
        ? "Signed in with a subscription"
        : "Signed in";
  if (signIn.models === 0) {
    return `${how}, but this provider offers no models for that kind of sign-in`;
  }
  return `${how}, ${signIn.models} ${signIn.models === 1 ? "model" : "models"}`;
}

function Working({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground">
      <ActivityMotion motion="spin" icon="Spinner" iconClassName="size-3.5" />
      {children}
    </p>
  );
}

function PromptForm({
  prompt,
  busy,
  onAnswer,
}: {
  prompt: NonNullable<SignInStepView["prompt"]>;
  busy: boolean;
  onAnswer: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  if (prompt.type === "select") {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{prompt.message}</p>
        <div className="flex flex-wrap gap-2">
          {(prompt.options ?? []).map((option) => (
            <Button
              key={option.id}
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onAnswer(option.id)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </div>
    );
  }
  const empty = value.trim() === "" && prompt.allowEmpty !== true;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!empty && !busy) {
          onAnswer(value.trim());
        }
      }}
    >
      <p className="text-xs text-muted-foreground">{prompt.message}</p>
      <div className="flex max-w-md items-center gap-2">
        <Input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          type={prompt.type === "secret" ? "password" : "text"}
          placeholder={prompt.placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-label={prompt.message}
        />
        <Button type="submit" variant="outline" disabled={busy || empty}>
          Continue
        </Button>
      </div>
    </form>
  );
}

function SubscriptionSignIn(props: {
  rpc: Rpc;
  provider: SignInProvider;
  onDone: () => void;
  onClose: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <SignInAttempt
      key={attempt}
      {...props}
      onRetry={() => setAttempt((count) => count + 1)}
    />
  );
}

function SignInAttempt({
  rpc,
  provider,
  onDone,
  onClose,
  onRetry,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  onDone: () => void;
  onClose: () => void;
  onRetry: () => void;
}) {
  const [step, setStep] = useState<SignInStepView | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef<SignInStepView | null>(null);
  const shown = useRef<object | null>(null);
  useEffect(() => {
    latest.current = step;
  }, [step]);

  useEffect(() => {
    const mine = {};
    shown.current = mine;
    rpc
      .call("signIns.start", { provider: provider.id, kind: "subscription" })
      .then(
        (started) => {
          if (shown.current !== mine) {
            void rpc.call("signIns.cancel", { id: started.id }).catch(() => {});
            return;
          }
          latest.current = started;
          setStep(started);
        },
        (error: unknown) => {
          if (shown.current === mine) setStartError(errorText(error));
        },
      );
    return () => {
      shown.current = null;
      const left = latest.current;
      latest.current = null;
      if (left !== null && left.status === "waiting") {
        void rpc.call("signIns.cancel", { id: left.id }).catch(() => {});
      }
    };
  }, [provider.id, rpc]);

  const waitingId = step?.status === "waiting" ? step.id : null;
  const rev = step?.rev;
  useEffect(() => {
    if (waitingId === null) return;
    const asking = { stopped: false, timer: undefined as Timer };
    const ask = (): void => {
      rpc
        .call("signIns.step", { id: waitingId, rev, waitMs: STEP_WAIT_MS })
        .then(
          (next) => {
            if (asking.stopped) return;
            if (next.rev === rev && next.status === "waiting") {
              asking.timer = setTimeout(ask, 0);
            } else {
              setStep(next);
            }
          },
          () => {
            if (!asking.stopped) asking.timer = setTimeout(ask, RETRY_MS);
          },
        );
    };
    ask();
    return () => {
      asking.stopped = true;
      clearTimeout(asking.timer);
    };
  }, [rev, rpc, waitingId]);

  const done = step?.status === "done";
  useEffect(() => {
    if (done) onDone();
  }, [done, onDone]);

  const answer = useCallback(
    (value: string) => {
      const current = latest.current;
      if (current === null || current.prompt === null) return;
      setBusy(true);
      rpc
        .call("signIns.answer", {
          id: current.id,
          promptId: current.prompt.id,
          value,
        })
        .then(setStep, (error: unknown) => setStartError(errorText(error)))
        .finally(() => setBusy(false));
    },
    [rpc],
  );

  if (startError !== null || step?.status === "failed") {
    return (
      <div className="space-y-2 pt-2">
        <p role="alert" className="text-xs text-destructive-text">
          {startError ?? step?.error ?? "The sign-in did not finish."}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }
  if (step === null) {
    return (
      <div className="pt-2">
        <Working>Starting the sign-in…</Working>
      </div>
    );
  }
  return (
    <div className="space-y-3 pt-2">
      {step.authUrl === null ? null : (
        <div className="space-y-2">
          <Button type="button" size="sm" asChild>
            <UrlLink href={step.authUrl.url} target="_blank" rel="noreferrer">
              Open the {provider.name} sign-in page
              <Icon name="ExternalLink" className="size-3.5" />
            </UrlLink>
          </Button>
          {step.authUrl.instructions === undefined ? null : (
            <p className="text-xs text-muted-foreground">
              {step.authUrl.instructions}
            </p>
          )}
        </div>
      )}
      {step.deviceCode === null ? null : (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">
            Enter this code at{" "}
            <UrlLink
              href={step.deviceCode.verificationUri}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              {step.deviceCode.verificationUri}
            </UrlLink>
          </p>
          <p
            aria-label="Sign-in code"
            className="font-mono text-base font-semibold tracking-widest"
          >
            {step.deviceCode.userCode}
          </p>
        </div>
      )}
      {step.notes.map((note) => (
        <p key={note.message} className="text-xs text-muted-foreground">
          {note.message}
          {(note.links ?? []).map((link) => (
            <UrlLink
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              className="ml-1 underline underline-offset-2"
            >
              {link.label ?? link.url}
            </UrlLink>
          ))}
        </p>
      ))}
      {step.prompt === null ? null : (
        <PromptForm
          key={step.prompt.id}
          prompt={step.prompt}
          busy={busy}
          onAnswer={answer}
        />
      )}
      {step.prompt === null || step.progress !== null ? (
        <Working>
          {step.progress ?? "Waiting for the sign-in to finish…"}
        </Working>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={onClose}>
        Cancel
      </Button>
    </div>
  );
}

function KeyForm({
  rpc,
  provider,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  onDone: () => void;
  onClose: () => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || key.trim() === "") return;
        setBusy(true);
        setError(null);
        rpc
          .call("signIns.setKey", { provider: provider.id, key: key.trim() })
          .then(
            () => {
              setKey("");
              onDone();
            },
            (failure: unknown) => setError(errorText(failure)),
          )
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex max-w-md items-center gap-2">
        <Input
          value={key}
          onChange={(event) => setKey(event.target.value)}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="API key"
          aria-label={`${provider.name} API key`}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={busy || key.trim() === ""}
        >
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        The key is kept sealed on this bb server and is not shown again.
      </p>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
    </form>
  );
}

function ProviderRow({
  rpc,
  provider,
  open,
  setOpen,
  onChanged,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  open: Open;
  setOpen: (open: Open) => void;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine =
    open !== null && open.provider === provider.id ? open.what : null;
  const close = useCallback(() => setOpen(null), [setOpen]);
  const done = useCallback(() => {
    setOpen(null);
    onChanged();
  }, [onChanged, setOpen]);
  const offers = (kind: Kind): boolean =>
    provider.methods.some((method) => method.kind === kind);
  const signOut = (): void => {
    setBusy(true);
    setError(null);
    rpc
      .call("signIns.signOut", { provider: provider.id })
      .then(done, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };

  const control =
    provider.signIn !== null ? (
      mine === "sign-out" ? (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={signOut}
          >
            Sign out of {provider.name}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            Keep
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen({ provider: provider.id, what: "sign-out" })}
        >
          Sign out
        </Button>
      )
    ) : mine === null ? (
      <div className="flex gap-2">
        {offers("subscription") ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Sign in to ${provider.name}`}
            onClick={() =>
              setOpen({ provider: provider.id, what: "subscription" })
            }
          >
            Sign in
          </Button>
        ) : null}
        {offers("key") ? (
          <Button
            type="button"
            variant={offers("subscription") ? "ghost" : "outline"}
            size="sm"
            aria-label={`Use an API key for ${provider.name}`}
            onClick={() => setOpen({ provider: provider.id, what: "key" })}
          >
            Use an API key
          </Button>
        ) : null}
      </div>
    ) : undefined;
  const panel =
    mine === "subscription" ? (
      <SubscriptionSignIn
        rpc={rpc}
        provider={provider}
        onDone={done}
        onClose={close}
      />
    ) : mine === "key" ? (
      <KeyForm rpc={rpc} provider={provider} onDone={done} onClose={close} />
    ) : undefined;

  return (
    <SettingsListItem
      title={provider.name}
      description={
        mine === "sign-out"
          ? "Threads that use its models will say so and wait until someone signs in again."
          : describeSignIn(provider)
      }
      control={control}
      error={error}
    >
      {panel}
    </SettingsListItem>
  );
}

export function ModelSignIns() {
  if (!useExperiment(EXPERIMENT_KEY)) {
    return (
      <SettingsListMessage>
        bb harness is an early adopter feature and is turned off. Turn on bb
        harness under Settings, Experiments to sign in and use it.
      </SettingsListMessage>
    );
  }
  return <SignIns />;
}

function SignIns() {
  const rpc = useRpc<typeof signInsRpcContract>();
  const list = useRpcQuery({
    contract: signInsRpcContract,
    method: "signIns.list",
    input: null,
  });
  const [open, setOpen] = useState<Open>(null);
  const [all, setAll] = useState(false);
  const refetch = list.refetch;
  const changed = useCallback(() => {
    void refetch();
  }, [refetch]);

  if (list.data === undefined) {
    return (
      <SettingsListMessage tone={list.error === null ? "muted" : "error"}>
        {list.error === null
          ? "Loading…"
          : `The sign-ins could not be read: ${list.error.message}`}
      </SettingsListMessage>
    );
  }
  const providers = list.data.providers;
  const signedIn = providers.filter((provider) => provider.signIn !== null);
  const offered = providers.filter((provider) => provider.signIn === null);
  const shown = all ? offered : offered.filter((provider) => provider.featured);
  const hidden = offered.length - shown.length;
  const row = (provider: SignInProvider) => (
    <ProviderRow
      key={provider.id}
      rpc={rpc}
      provider={provider}
      open={open}
      setOpen={setOpen}
      onChanged={changed}
    />
  );
  return (
    <div className="space-y-6">
      {signedIn.length === 0 ? (
        <SettingsListMessage>
          Not signed in to any model provider yet, so bb harness has no model to
          use. Sign in to one below.
        </SettingsListMessage>
      ) : (
        <SettingsList title="Signed in">{signedIn.map(row)}</SettingsList>
      )}
      <div className="space-y-2">
        <SettingsList title="Model providers">{shown.map(row)}</SettingsList>
        {hidden > 0 || all ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => setAll((value) => !value)}
          >
            {all ? "Show fewer" : `Show ${hidden} more`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
