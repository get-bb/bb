import { useCallback, useEffect, useRef, useState } from "react";
import {
  UrlLink,
  experimental_useExperiment as useExperiment,
  experimental_useRpcQuery as useRpcQuery,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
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
  type SignIn,
  type SignInAccount,
  type SignInProvider,
  type SignInStepView,
} from "./src/sign-ins/contract.js";

const STEP_WAIT_MS = 20_000;
const RETRY_MS = 2_000;

type Rpc = ReturnType<typeof useRpc<typeof signInsRpcContract>>;
type Kind = "subscription" | "key";
type Timer = ReturnType<typeof setTimeout> | undefined;
type What = "subscription" | "key" | "sign-out" | "rename" | "add";
type Open = {
  provider: string;
  account?: string;
  adding?: boolean;
  what: What;
} | null;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeSignIn(signIn: SignIn | null): string {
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
  account?: string | undefined;
  add?: boolean | undefined;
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
  account,
  add,
  onDone,
  onClose,
  onRetry,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  account?: string | undefined;
  add?: boolean | undefined;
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
      .call("signIns.start", {
        provider: provider.id,
        kind: "subscription",
        ...(account === undefined ? {} : { account }),
        ...(add === true ? { add } : {}),
      })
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
  }, [account, add, provider.id, rpc]);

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
  account,
  add,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  account?: string | undefined;
  add?: boolean | undefined;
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
          .call("signIns.setKey", {
            provider: provider.id,
            key: key.trim(),
            ...(account === undefined ? {} : { account }),
            ...(add === true ? { add } : {}),
          })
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

function RenameForm({
  rpc,
  provider,
  account,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  account: SignInAccount;
  onDone: () => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(account.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(null);
        rpc
          .call("signIns.rename", {
            provider: provider.id,
            account: account.id,
            label: label.trim(),
          })
          .then(onDone, (failure: unknown) => setError(errorText(failure)))
          .finally(() => setBusy(false));
      }}
    >
      <div className="flex max-w-md items-center gap-2">
        <Input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          maxLength={80}
          autoComplete="off"
          aria-label={`Name of ${account.label}`}
          placeholder="Work, Personal…"
        />
        <Button type="submit" variant="outline" disabled={busy}>
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
    </form>
  );
}

function MethodButtons({
  provider,
  adding,
  onPick,
}: {
  provider: SignInProvider;
  adding: boolean;
  onPick: (kind: Kind) => void;
}) {
  const offers = (kind: Kind): boolean =>
    provider.methods.some((method) => method.kind === kind);
  return (
    <div className="flex gap-2">
      {offers("subscription") ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={
            adding
              ? `Sign in to another ${provider.name} account`
              : `Sign in to ${provider.name}`
          }
          onClick={() => onPick("subscription")}
        >
          Sign in
        </Button>
      ) : null}
      {offers("key") ? (
        <Button
          type="button"
          variant={offers("subscription") ? "ghost" : "outline"}
          size="sm"
          aria-label={
            adding
              ? `Add an API key for ${provider.name}`
              : `Use an API key for ${provider.name}`
          }
          onClick={() => onPick("key")}
        >
          Use an API key
        </Button>
      ) : null}
    </div>
  );
}

function SignInPanel({
  rpc,
  provider,
  what,
  account,
  add,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  what: What | null;
  account?: string | undefined;
  add?: boolean | undefined;
  onDone: () => void;
  onClose: () => void;
}) {
  if (what === "subscription") {
    return (
      <SubscriptionSignIn
        rpc={rpc}
        provider={provider}
        account={account}
        add={add}
        onDone={onDone}
        onClose={onClose}
      />
    );
  }
  if (what === "key") {
    return (
      <KeyForm
        rpc={rpc}
        provider={provider}
        account={account}
        add={add}
        onDone={onDone}
        onClose={onClose}
      />
    );
  }
  return null;
}

function openFor(
  open: Open,
  provider: string,
  account: string | undefined,
  adding: boolean,
): What | null {
  return open !== null &&
    open.provider === provider &&
    open.account === account &&
    (open.adding === true) === adding
    ? open.what
    : null;
}

function AccountMenu({
  account,
  busy,
  onMakeDefault,
  onRename,
  onSignInAgain,
  onSignOut,
}: {
  account: SignInAccount;
  busy: boolean;
  onMakeDefault: () => void;
  onRename: () => void;
  onSignInAgain: () => void;
  onSignOut: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={busy}
          className="size-8 shrink-0 text-muted-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground"
          aria-label={`Actions for ${account.label}`}
        >
          <Icon name="MoreHorizontal" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle={account.label}>
        {account.isDefault ? null : (
          <DropdownMenuItem onSelect={onMakeDefault}>
            Make default
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignInAgain}>
          Sign in again
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onSignOut}>
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountRow({
  rpc,
  provider,
  account,
  open,
  setOpen,
  onChanged,
}: {
  rpc: Rpc;
  provider: SignInProvider;
  account: SignInAccount;
  open: Open;
  setOpen: (open: Open) => void;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const several = provider.accounts.length > 1;
  const mine = openFor(open, provider.id, account.id, false);
  const close = useCallback(() => setOpen(null), [setOpen]);
  const done = useCallback(() => {
    setOpen(null);
    onChanged();
  }, [onChanged, setOpen]);
  const call = (work: () => Promise<unknown>): void => {
    setBusy(true);
    setError(null);
    work()
      .then(done, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  const show = (what: What): void =>
    setOpen({ provider: provider.id, account: account.id, what });
  const signInAgain = (): void => {
    const offered = provider.methods.some(
      (method) => method.kind === account.kind,
    );
    show(offered ? account.kind : (provider.methods[0]?.kind ?? account.kind));
  };
  const named = several ? account.label : provider.name;
  const next = provider.accounts.find(
    (other) =>
      other.id !== account.id && (other.isDefault || !account.isDefault),
  );
  const ranOut = account.ranOut === true;
  const again = ranOut ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Sign in to ${named} again`}
      onClick={signInAgain}
    >
      Sign in again
    </Button>
  ) : null;
  const signOut = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => show("sign-out")}
    >
      Sign out
    </Button>
  );
  const control =
    mine === "sign-out" ? (
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            call(() =>
              rpc.call("signIns.signOut", {
                provider: provider.id,
                ...(several ? { account: account.id } : {}),
              }),
            )
          }
        >
          Sign out of {named}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          Keep
        </Button>
      </div>
    ) : mine !== null ? undefined : several ? (
      <div className="flex items-center gap-2">
        {again}
        <AccountMenu
          account={account}
          busy={busy}
          onMakeDefault={() =>
            call(() =>
              rpc.call("signIns.setDefault", {
                provider: provider.id,
                account: account.id,
              }),
            )
          }
          onRename={() => show("rename")}
          onSignInAgain={signInAgain}
          onSignOut={() => show("sign-out")}
        />
      </div>
    ) : again === null ? (
      signOut
    ) : (
      <div className="flex gap-2">
        {again}
        {signOut}
      </div>
    );
  const description =
    mine === "sign-out"
      ? next === undefined
        ? "Threads that use its models will say so and wait until someone signs in again."
        : `Threads that use this account switch to ${next.label}.`
      : ranOut
        ? undefined
        : describeSignIn(account);
  const shownError =
    error ??
    (ranOut && mine !== "sign-out"
      ? `The sign-in has run out. Sign in again to use ${several ? "this account" : "its models"}.`
      : null);
  return (
    <SettingsListItem
      title={named}
      meta={
        several
          ? [provider.name, account.isDefault ? "Default" : null]
          : undefined
      }
      description={description}
      control={control}
      error={shownError}
    >
      {mine === "rename" ? (
        <RenameForm
          rpc={rpc}
          provider={provider}
          account={account}
          onDone={done}
          onClose={close}
        />
      ) : mine === "subscription" || mine === "key" ? (
        <SignInPanel
          rpc={rpc}
          provider={provider}
          what={mine}
          account={account.id}
          onDone={done}
          onClose={close}
        />
      ) : undefined}
    </SettingsListItem>
  );
}

function AddingRow({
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
  const mine = openFor(open, provider.id, undefined, true);
  const close = useCallback(() => setOpen(null), [setOpen]);
  const done = useCallback(() => {
    setOpen(null);
    onChanged();
  }, [onChanged, setOpen]);
  if (mine === null) {
    return null;
  }
  const pick = (kind: Kind): void =>
    setOpen({ provider: provider.id, adding: true, what: kind });
  return (
    <SettingsListItem
      title={`New ${provider.name} account`}
      control={
        mine === "add" ? (
          <div className="flex gap-2">
            <MethodButtons provider={provider} adding onPick={pick} />
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Cancel
            </Button>
          </div>
        ) : undefined
      }
    >
      {mine === "add" ? undefined : (
        <SignInPanel
          rpc={rpc}
          provider={provider}
          what={mine}
          add
          onDone={done}
          onClose={close}
        />
      )}
    </SettingsListItem>
  );
}

function AddAccount({
  providers,
  setOpen,
}: {
  providers: readonly SignInProvider[];
  setOpen: (open: Open) => void;
}) {
  const open = (provider: SignInProvider): void => {
    const kinds = provider.methods.map((method) => method.kind);
    setOpen({
      provider: provider.id,
      adding: true,
      what: kinds.length === 1 && kinds[0] !== undefined ? kinds[0] : "add",
    });
  };
  return (
    <div role="listitem" className="py-2.5 text-sm first:pt-0 last:pb-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-3 text-muted-foreground"
          >
            <Icon name="Plus" className="size-3.5" />
            Add another account
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" mobileTitle="Add an account to">
          <DropdownMenuLabel>Add an account to</DropdownMenuLabel>
          {providers.map((provider) => (
            <DropdownMenuItem key={provider.id} onSelect={() => open(provider)}>
              {provider.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ProviderRows({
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
  const mine = openFor(open, provider.id, undefined, false);
  const close = useCallback(() => setOpen(null), [setOpen]);
  const done = useCallback(() => {
    setOpen(null);
    onChanged();
  }, [onChanged, setOpen]);
  const pick = (kind: Kind): void =>
    setOpen({ provider: provider.id, what: kind });

  if (provider.accounts.length === 0) {
    return (
      <SettingsListItem
        title={provider.name}
        description="Not signed in"
        control={
          mine === null ? (
            <MethodButtons provider={provider} adding={false} onPick={pick} />
          ) : undefined
        }
      >
        {mine === null ? undefined : (
          <SignInPanel
            rpc={rpc}
            provider={provider}
            what={mine}
            onDone={done}
            onClose={close}
          />
        )}
      </SettingsListItem>
    );
  }
  return (
    <>
      {provider.accounts.map((account) => (
        <AccountRow
          key={account.id}
          rpc={rpc}
          provider={provider}
          account={account}
          open={open}
          setOpen={setOpen}
          onChanged={onChanged}
        />
      ))}
      <AddingRow
        rpc={rpc}
        provider={provider}
        open={open}
        setOpen={setOpen}
        onChanged={onChanged}
      />
    </>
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
  const signedIn = providers.filter((provider) => provider.accounts.length > 0);
  const offered = providers.filter(
    (provider) => provider.accounts.length === 0,
  );
  const shown = all ? offered : offered.filter((provider) => provider.featured);
  const hidden = offered.length - shown.length;
  const addable = signedIn.filter((provider) => provider.multipleAccounts);
  const row = (provider: SignInProvider) => (
    <ProviderRows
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
        <SettingsList title="Signed in">
          {signedIn.map(row)}
          {addable.length === 0 || open?.adding === true ? null : (
            <AddAccount providers={addable} setOpen={setOpen} />
          )}
        </SettingsList>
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
