import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, Providers, Threads } from "@get-bb/plugin";
import { useEvent, useService } from "@get-bb/plugin/app";
import {
  NewThreadComposer,
  ProviderIcon,
  useProviders,
  type ThreadHeaderRowProps,
} from "@get-bb/plugin/experimental-ui";
import type {
  HomepageSectionProps,
  NavPanelProps,
  NewThreadRequest,
} from "@get-bb/plugin/ui";
import {
  UsageReports,
  type UsageSnapshot,
} from "bb-plugin-bb--provider-usage/contract";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import type { AccountSummary, PoolStatus } from "./src/contracts.js";
import { AccountPool } from "./src/contract.js";
import { PoolThreads, type ThreadAccountRoute } from "./src/thread-contract.js";

const ACCOUNT_THREAD_PATH = "account-thread";
const DIRECT_PROVIDER_IDS = ["acp-antigravity", "acp-grok"];

function providerIdForPool(provider: AccountSummary["provider"]): string {
  return provider === "claude" ? "claude-code" : "codex";
}

function accountName(
  account: Pick<AccountSummary, "provider" | "label">,
): string {
  const provider = account.provider === "claude" ? "Claude" : "Codex";
  return account.label.toLowerCase().startsWith(`${provider.toLowerCase()} `)
    ? account.label
    : `${provider} ${account.label}`;
}

function AccountProviderIcon({ providerId }: { providerId: string }) {
  const { providers } = useProviders();
  return (
    <ProviderIcon
      providerKind="agent"
      provider={
        providers.find((provider) => provider.id === providerId) ?? {
          id: providerId,
        }
      }
      fallback="Bot"
      className="size-3.5 shrink-0"
    />
  );
}

function usePoolStatus() {
  const pool = useService(AccountPool);
  const [status, setStatus] = useState<PoolStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await pool.status();
      if (request === generation.current) {
        setStatus(next);
        setError(null);
      }
    } catch {
      if (request === generation.current)
        setError("Account Pooler could not be loaded.");
    }
  }, [pool]);
  useEffect(() => {
    void refresh();
    const current = generation;
    return () => {
      current.current++;
    };
  }, [refresh]);
  useEvent(AccountPool, "accountsChanged", () => {
    void refresh();
  });
  useEvent(AccountPool, "configChanged", () => {
    void refresh();
  });
  return { status, error };
}

function machineLoginNames({
  machines,
}: UsageSnapshot): ReadonlyMap<string, string> {
  const labels = new Map<string, Set<string | null>>();
  for (const machine of machines) {
    if (machine.status !== "connected" || machine.id.startsWith("source:"))
      continue;
    for (const { providerId, accountLabel } of machine.providers)
      labels.set(
        providerId,
        (labels.get(providerId) ?? new Set()).add(accountLabel),
      );
  }
  const names = new Map<string, string>();
  for (const [providerId, [label, ...others]] of labels)
    if (label && others.length === 0) names.set(providerId, label);
  return names;
}

function useMachineLoginNames(): ReadonlyMap<string, string> {
  const usage = useService(UsageReports);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const snapshot = await usage.getUsage({
        force: false,
        machineIds: [],
        providerIds: [],
        maxAgeMs: 0,
      });
      if (request === generation.current) setNames(machineLoginNames(snapshot));
    } catch {}
  }, [usage]);
  useEffect(() => {
    void refresh();
    const current = generation;
    return () => {
      current.current++;
    };
  }, [refresh]);
  useEvent(UsageReports, "accountRenamed", () => {
    void refresh();
  });
  return names;
}

export function AccountThreadLauncher({ projectId }: HomepageSectionProps) {
  const { status, error } = usePoolStatus();
  const { providers } = useProviders();
  const loginNames = useMachineLoginNames();
  const navigate = useService(Navigate);
  if (error !== null)
    return <p className="text-sm text-muted-foreground">{error}</p>;
  if (status === null) return null;
  const directProviders = providers.filter(
    (provider) =>
      provider.available && DIRECT_PROVIDER_IDS.includes(provider.id),
  );
  const open = (subPath: string) =>
    navigate.toPluginPanel(ACCOUNT_THREAD_PATH, {
      subPath,
      ...(projectId === null
        ? {}
        : {
            search: new URLSearchParams({ projectId }).toString(),
          }),
    });
  const enabledAccounts = status.accounts.filter((account) => account.enabled);
  const hasDisabledRouting = enabledAccounts.some(
    (account) => !status.routing[account.provider],
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {enabledAccounts.map((account) => (
        <Button
          key={account.id}
          variant="outline"
          size="sm"
          aria-label={accountName(account)}
          disabled={
            !status.routing[account.provider] || status.parent?.mode === "proxy"
          }
          onClick={() => open(account.id)}
        >
          <AccountProviderIcon
            providerId={providerIdForPool(account.provider)}
          />
          {account.label}
        </Button>
      ))}
      {directProviders.map((provider) => (
        <Button
          key={provider.id}
          variant="outline"
          size="sm"
          aria-label={
            loginNames.has(provider.id)
              ? `${loginNames.get(provider.id)} (${provider.displayName})`
              : undefined
          }
          onClick={() => open(provider.id)}
        >
          <AccountProviderIcon providerId={provider.id} />
          {loginNames.get(provider.id) ?? provider.displayName}
        </Button>
      ))}
      {status.accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add an account in Account Pooler settings.
        </p>
      ) : enabledAccounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Enable an account in Account Pooler settings to start an
          account-specific thread.
        </p>
      ) : null}
      {status.parent?.mode === "proxy" ? (
        <p className="text-sm text-muted-foreground">
          The parent pool does not expose selectable accounts.
        </p>
      ) : hasDisabledRouting ? (
        <p className="text-sm text-muted-foreground">
          Enable provider routing in Account Pooler settings to start a thread
          on that account.
        </p>
      ) : null}
    </div>
  );
}

function ProviderThreadPage({
  providerId,
  projectId,
}: {
  providerId: string;
  projectId: string | undefined;
}) {
  const { status, providers } = useProviders();
  const loginNames = useMachineLoginNames();
  const providerCalls = useService(Providers);
  const threads = useService(Threads);
  const navigate = useService(Navigate);
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const provider = providers.find((item) => item.id === providerId);
  useEffect(() => {
    const controller = new AbortController();
    providerCalls.states({ providerId, signal: controller.signal }).then(
      (states) => {
        if (controller.signal.aborted) return;
        const state = states.providers.find(
          (item) => item.providerId === providerId,
        )?.status;
        setSignInNeeded(state === "unauthenticated" || state === "expired");
      },
      () => {},
    );
    return () => controller.abort();
  }, [providerId, providerCalls]);
  if (provider === undefined || !provider.available)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {status === "loading"
          ? "Loading providers…"
          : "This provider is not available."}
      </p>
    );
  const submit = async (request: NewThreadRequest) => {
    setError(null);
    try {
      if (request.providerId !== providerId)
        throw new Error(
          `This page starts ${provider.displayName} threads. Use New thread to pick another provider.`,
        );
      const thread = await threads.spawn(request);
      navigate.toThread(thread.id);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The thread could not be started.",
      );
      throw cause;
    }
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b px-4 py-3 text-sm">
        <div className="flex items-center gap-1.5 font-medium">
          <AccountProviderIcon providerId={providerId} />
          {loginNames.get(providerId) ?? provider.displayName}
        </div>
        <p className="text-muted-foreground">
          Uses the machine's {provider.displayName} login. Account Pooler does
          not manage it.
        </p>
        {signInNeeded ? (
          <p role="status" className="mt-2 text-destructive">
            Sign-in needed. {provider.strings?.signInHint}
          </p>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="mt-2 text-destructive">
            {error}
          </p>
        )}
      </div>
      <NewThreadComposer
        key={providerId}
        defaultProjectId={projectId}
        defaultProviderId={providerId}
        draftKey={`account-pool/new-thread/${providerId}`}
        className="min-h-0 flex-1"
        onSubmit={submit}
      />
    </div>
  );
}

export function AccountThreadPage(props: NavPanelProps) {
  return DIRECT_PROVIDER_IDS.includes(props.subPath) ? (
    <ProviderThreadPage
      providerId={props.subPath}
      projectId={
        new URLSearchParams(props.experimental_search).get("projectId") ||
        undefined
      }
    />
  ) : (
    <PooledAccountThreadPage {...props} />
  );
}

function PooledAccountThreadPage({
  subPath,
  experimental_search,
}: NavPanelProps) {
  const { status, error: loadError } = usePoolStatus();
  const poolThreads = useService(PoolThreads);
  const threads = useService(Threads);
  const navigate = useService(Navigate);
  const [error, setError] = useState<string | null>(null);
  const account = status?.accounts.find((item) => item.id === subPath) ?? null;
  const search = new URLSearchParams(experimental_search);
  const projectId = search.get("projectId") || undefined;
  const continuedThreadId = search.get("continueFrom") || null;
  const environmentId = search.get("environmentId") || null;
  const submit = useCallback(
    async (request: NewThreadRequest) => {
      setError(null);
      try {
        const metadata = await poolThreads.prepare({
          accountId: subPath,
          providerId: request.providerId,
        });
        const thread = await threads.spawn({
          ...request,
          pluginMetadata: metadata,
        });
        navigate.toThread(thread.id);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "The account-specific thread could not be started.",
        );
        throw cause;
      }
    },
    [navigate, poolThreads, subPath, threads],
  );
  if (status === null)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {loadError ?? "Loading accounts…"}
      </p>
    );
  if (account === null)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        This account is no longer available.
      </p>
    );
  const available =
    account.enabled &&
    status.routing[account.provider] &&
    status.parent?.mode !== "proxy";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b px-4 py-3 text-sm">
        <div className="flex items-center gap-1.5 font-medium">
          <AccountProviderIcon
            providerId={providerIdForPool(account.provider)}
          />
          {accountName(account)}
        </div>
        <p className="text-muted-foreground">
          {account.email === null
            ? "Login identity unavailable."
            : `Login: ${account.email}.`}{" "}
          This thread stops if the account cannot serve. It will not switch
          accounts automatically.
        </p>
        {continuedThreadId === null ? null : (
          <p className="text-muted-foreground">
            A thread keeps its provider, so this continues in a new thread that
            reads the previous one for context.
          </p>
        )}
        {(error ?? loadError) ? (
          <p role="alert" className="mt-2 text-destructive">
            {error ?? loadError}
          </p>
        ) : null}
      </div>
      {available ? (
        <NewThreadComposer
          key={`${account.id}/${continuedThreadId}`}
          defaultProjectId={projectId}
          defaultProviderId={providerIdForPool(account.provider)}
          modelScope={account.id}
          {...(environmentId === null
            ? {}
            : {
                defaultEnvironment: {
                  type: "reuse" as const,
                  environmentId,
                },
              })}
          {...(continuedThreadId === null
            ? {}
            : { initialPrompt: `Continue from @thread:${continuedThreadId} ` })}
          draftKey={
            continuedThreadId === null
              ? `account-pool/new-thread/${account.id}`
              : `account-pool/new-thread/${account.id}/${continuedThreadId}`
          }
          className="min-h-0 flex-1"
          onSubmit={submit}
        />
      ) : (
        <p className="p-4 text-sm text-muted-foreground">
          The selected account's route is unavailable. Enable it in Account
          Pooler settings before starting.
        </p>
      )}
    </div>
  );
}

export function describeThreadAccount(
  route: ThreadAccountRoute,
  accounts: readonly AccountSummary[],
): { title: string; note: string | null; detail: string; warning: boolean } {
  const provider = route.providerId === "claude-code" ? "Claude" : "Codex";
  const name = (id: string) => {
    const account = accounts.find((item) => item.id === id);
    return account === undefined
      ? `${provider} account ${id.slice(0, 8)}`
      : accountName(account);
  };
  const observed = route.lastServed;
  const when =
    observed === null ? "" : new Date(observed.observedAt).toLocaleString();
  if (route.binding === null) {
    if (route.route === "direct")
      return {
        title: provider,
        note: "Machine login",
        detail: "This chat does not use Account Pooler.",
        warning: false,
      };
    const servedAccountId = observed?.accountId ?? null;
    return servedAccountId === null
      ? {
          title: provider,
          note: "Automatic account",
          detail: "Account Pooler picks the account.",
          warning: false,
        }
      : {
          title: name(servedAccountId),
          note: "Automatic",
          detail: `Last served at ${when}. Account Pooler can change the account.`,
          warning: false,
        };
  }
  const { accountId } = route.binding;
  const confirmed =
    observed?.requestedAccountId === accountId &&
    observed.accountId === accountId;
  const unavailable =
    route.route === "unavailable" || route.route === "unsupported";
  return {
    title: name(accountId),
    note: unavailable ? "Routing unavailable" : null,
    detail: unavailable
      ? confirmed
        ? `Routing unavailable. Last confirmed at ${when}. No automatic failover.`
        : "Routing unavailable. No automatic failover."
      : confirmed
        ? `Confirmed routing at ${when}. No automatic failover.`
        : "Routing not yet confirmed. No automatic failover.",
    warning: unavailable,
  };
}

function SwitchAccountMenu({
  threadId,
  projectId,
  environmentId,
  route,
  accounts,
  onSwitched,
  onError,
}: {
  threadId: string;
  projectId: string;
  environmentId: string | null;
  route: ThreadAccountRoute;
  accounts: readonly AccountSummary[];
  onSwitched: () => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const poolThreads = useService(PoolThreads);
  const navigate = useService(Navigate);
  const [switching, setSwitching] = useState(false);
  const inThread = accounts.filter(
    (account) => providerIdForPool(account.provider) === route.providerId,
  );
  const inNewThread = accounts.filter(
    (account) => providerIdForPool(account.provider) !== route.providerId,
  );
  const switchTo = async (accountId: string) => {
    if (accountId === route.binding?.accountId) return;
    setSwitching(true);
    onError(null);
    try {
      await poolThreads.switchAccount({ threadId, accountId });
      await onSwitched();
    } catch (cause) {
      onError(
        cause instanceof Error
          ? cause.message
          : "The account could not be switched.",
      );
    } finally {
      setSwitching(false);
    }
  };
  const continueOn = (accountId: string) =>
    navigate.toPluginPanel(ACCOUNT_THREAD_PATH, {
      subPath: accountId,
      search: new URLSearchParams({
        projectId,
        continueFrom: threadId,
        ...(environmentId === null ? {} : { environmentId }),
      }).toString(),
    });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-xs"
          disabled={switching}
        >
          {switching ? "Switching…" : "Switch account"}
          <Icon name="ChevronDown" aria-hidden="true" className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle="Switch account">
        {inThread.length === 0 ? null : (
          <DropdownMenuLabel>Keep this chat</DropdownMenuLabel>
        )}
        {inThread.map((account) => (
          <DropdownMenuItem
            key={account.id}
            role="menuitemradio"
            aria-checked={account.id === route.binding?.accountId}
            aria-label={accountName(account)}
            onSelect={() => void switchTo(account.id)}
          >
            <AccountProviderIcon
              providerId={providerIdForPool(account.provider)}
            />
            <span className="min-w-0 flex-1 truncate">{account.label}</span>
            {account.id === route.binding?.accountId ? (
              <Icon name="Check" aria-hidden="true" />
            ) : null}
          </DropdownMenuItem>
        ))}
        {inThread.length === 0 || inNewThread.length === 0 ? null : (
          <DropdownMenuSeparator />
        )}
        {inNewThread.length === 0 ? null : (
          <DropdownMenuLabel>Continue in a new chat</DropdownMenuLabel>
        )}
        {inNewThread.map((account) => (
          <DropdownMenuItem
            key={account.id}
            aria-label={accountName(account)}
            onSelect={() => continueOn(account.id)}
          >
            <AccountProviderIcon
              providerId={providerIdForPool(account.provider)}
            />
            <span className="min-w-0 flex-1 truncate">{account.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThreadAccountHeader({
  threadId,
  projectId,
  environment,
}: ThreadHeaderRowProps) {
  const { status } = usePoolStatus();
  const poolThreads = useService(PoolThreads);
  const [route, setRoute] = useState<ThreadAccountRoute | null>(null);
  const [error, setError] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await poolThreads.route({ threadId });
      if (request === generation.current) {
        setRoute(next);
        setError(false);
      }
    } catch {
      if (request === generation.current) setError(true);
    }
  }, [poolThreads, threadId]);
  useEffect(() => {
    setRoute(null);
    setSwitchError(null);
    void refresh();
    const current = generation;
    return () => {
      current.current++;
    };
  }, [refresh]);
  useEvent(PoolThreads, "routeChanged", (changed) => {
    if (changed.threadId === threadId) void refresh();
  });
  useEvent(AccountPool, "accountsChanged", () => {
    void refresh();
  });
  useEvent(AccountPool, "configChanged", () => {
    void refresh();
  });
  const description =
    route === null
      ? null
      : describeThreadAccount(route, status?.accounts ?? []);
  const selectable =
    status === null || status.parent?.mode === "proxy"
      ? []
      : status.accounts.filter(
          (account) => account.enabled && status.routing[account.provider],
        );
  if (
    route === null ||
    description === null ||
    route.route === "unsupported" ||
    (route.binding === null && selectable.length === 0)
  )
    return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 border-b px-4 py-2 text-xs"
      aria-label="Thread account routing"
    >
      <AccountProviderIcon providerId={route.providerId} />
      <span
        className={
          description.warning ? "font-medium text-destructive" : "font-medium"
        }
        title={description.detail}
      >
        {description.title}
      </span>
      {description.note === null ? null : (
        <span className="text-muted-foreground">{description.note}</span>
      )}
      {error ? (
        <span role="status" className="text-muted-foreground">
          Could not refresh routing.
        </span>
      ) : null}
      {selectable.length === 0 ? null : (
        <span className="ml-auto">
          <SwitchAccountMenu
            threadId={threadId}
            projectId={projectId}
            environmentId={environment?.id ?? null}
            route={route}
            accounts={selectable}
            onSwitched={refresh}
            onError={setSwitchError}
          />
        </span>
      )}
      {switchError === null ? null : (
        <span role="alert" className="basis-full text-destructive">
          {switchError}
        </span>
      )}
    </div>
  );
}
