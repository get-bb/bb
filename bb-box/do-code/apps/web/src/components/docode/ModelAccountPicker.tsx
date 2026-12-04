/**
 * do-code: which account a thread's model runs on, beside the model picker. Drawn only where
 * there is a choice: the thread's owner has more than one account with the model's provider,
 * their own and the workspace's together (`plugins/model-access`, the `accounts` op).
 *
 * In a thread the choice is the thread's, and its next request to the model is made with it,
 * mid-run included; a sub-thread follows its parent's choice unless it has one of its own. On a
 * new thread's composer it is the person's: the account their new threads start on.
 */
import { servesDoor } from "~/served";
import { KeyRoundIcon } from "~/lib/icons";
import { useEffect, useState } from "react";

import {
  ComposerControl,
  ComposerControlChevron,
  ComposerControlIcon,
  ComposerControlSeparator,
  type ComposerControlSize,
} from "~/components/chat/ComposerControl";
import { composerFloatingLayerProps } from "~/components/chat/composerEventScope";
import { ChoiceMenu } from "~/components/common/ChoiceMenu";
import { toastManager } from "~/toasts";

import { api, errorMessage, useApiQuery } from "./api";

type Scope = "personal" | "workspace";
type AccountRef = { readonly scope: Scope; readonly accountId: string };

/** The `accounts` op's answer; see `plugins/model-access/contract.ts`. */
export interface ModelAccounts {
  readonly provider: string;
  readonly providerName: string;
  readonly accounts: ReadonlyArray<{
    readonly scope: Scope;
    readonly accountId: string;
    readonly label: string;
    readonly kind: "subscription" | "key";
    readonly subscription: boolean;
    readonly default: boolean;
  }>;
  readonly chosen: AccountRef | null;
  readonly via: "thread" | "parent" | "default";
  readonly inUse: AccountRef | null;
  /** What the thread would use with no choice of its own. */
  readonly byDefault: AccountRef | null;
  readonly canChoose: boolean;
}

/** The provider of a Do Code model id: `anthropic` of `anthropic/claude-sonnet-4-5`. */
export const providerOfModel = (
  model: string | null | undefined,
): string | null => {
  if (!model) return null;
  const slash = model.indexOf("/");
  return slash <= 0 ? null : model.slice(0, slash);
};

/**
 * The providers a person can sign in to, read once for the page: only a model of one of them
 * has accounts to choose from (the echo model, or one the deployment offers by its own key,
 * has none, and the backend refuses to list accounts for a provider it does not know).
 */
let signInProviders: Promise<ReadonlySet<string>> | undefined;
const readSignInProviders = () =>
  (signInProviders ??= api
    .get<{ providers: ReadonlyArray<{ id: string }> }>(
      "/model-access/providers",
    )
    .then(
      ({ providers }) => new Set(providers.map((provider) => provider.id)),
      (error: unknown) => {
        // Read again the next time a picker is drawn.
        signInProviders = undefined;
        throw error;
      },
    ));

function useSignInProvider(provider: string | null, served: boolean): boolean {
  const [known, setKnown] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!served || provider === null) return;
    let live = true;
    readSignInProviders().then(
      (ids) => {
        if (live) setKnown(ids);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [provider, served]);
  return provider !== null && known?.has(provider) === true;
}

const DEFAULT = "default";
const keyOf = (ref: AccountRef) => `${ref.scope}:${ref.accountId}`;
const same = (a: AccountRef | null, b: AccountRef | null) =>
  a !== null &&
  b !== null &&
  a.scope === b.scope &&
  a.accountId === b.accountId;

/** What an account is, shown at the end of its row. */
function Detail({ children }: { readonly children: string | null }) {
  return children === null ? null : (
    <span className="text-xs text-muted-foreground">{children}</span>
  );
}

export function ModelAccountPicker({
  model,
  threadId,
  draftThreadId,
  size = "sm",
}: {
  /** The model the composer has chosen, by its Do Code id. */
  readonly model: string | null | undefined;
  /** The thread, once there is one. */
  readonly threadId: string | null;
  /** A new thread's draft: the account is then the person's for their new threads. */
  readonly draftThreadId: string | null;
  readonly size?: ComposerControlSize;
}) {
  const provider = providerOfModel(model);
  // A thread's accounts; for a new thread's draft, the person's for their new threads.
  const where =
    threadId !== null
      ? `thread:${threadId}`
      : draftThreadId !== null
        ? "new"
        : null;
  // do-code: asked only where the backend serves it, for a provider one signs in to.
  const served =
    servesDoor("GET", "/model-access/accounts") &&
    servesDoor("GET", "/model-access/providers");
  const signsIn = useSignInProvider(provider, served);
  const query = useApiQuery<ModelAccounts>(
    !signsIn || where === null ? null : `model-accounts:${provider}:${where}`,
    (signal) =>
      api.get("/model-access/accounts", {
        query: { provider, ...(threadId !== null ? { threadId } : {}) },
        signal,
      }),
    // A draft that becomes its thread reads the thread's accounts: the person's stay drawn
    // until they come, so the picker (and a menu opened on it) is not taken away meanwhile.
    { keepAcrossKeys: true },
  );
  const [saving, setSaving] = useState(false);
  const data = query.data?.provider === provider ? query.data : undefined;
  if (data === undefined || !data.canChoose || data.accounts.length < 2)
    return null;

  const used = data.accounts.find((account) => same(account, data.inUse));
  const label = used?.label ?? "Not signed in";
  const mine = data.accounts.filter((account) => account.scope === "personal");
  const theirs = data.accounts.filter(
    (account) => account.scope === "workspace",
  );
  // For new threads there is no default beside the accounts: the one chosen is the default.
  const draft = threadId === null;
  const value = draft
    ? data.inUse === null
      ? ""
      : keyOf(data.inUse)
    : data.via === "parent" || data.chosen === null
      ? DEFAULT
      : keyOf(data.chosen);
  const defaultUse =
    data.accounts.find((account) => same(account, data.byDefault))?.label ??
    null;

  const choose = async (next: string) => {
    const account =
      next === DEFAULT
        ? null
        : (data.accounts.find((candidate) => keyOf(candidate) === next) ??
          null);
    setSaving(true);
    try {
      await api.put("/model-access/accounts", {
        provider: data.provider,
        ...(threadId !== null ? { threadId } : {}),
        account:
          account === null
            ? null
            : { scope: account.scope, accountId: account.accountId },
      });
      await query.reload();
    } catch (cause) {
      toastManager.add({ type: "error", title: errorMessage(cause) });
    }
    setSaving(false);
  };

  const option = (account: ModelAccounts["accounts"][number]) => ({
    value: keyOf(account),
    label: account.label,
    attributes: { "data-model-account": account.label },
    endContent: (
      <Detail>
        {account.kind === "key"
          ? "Key"
          : account.subscription
            ? "Subscription"
            : "Account"}
      </Detail>
    ),
  });
  const onChange = (next: string) => void choose(next);
  const title =
    threadId === null
      ? `${data.providerName} account for new threads`
      : `${data.providerName} account for this thread`;

  return (
    <>
      <ComposerControlSeparator size={size} />
      <ChoiceMenu
        placement="above"
        menuWidth={256}
        {...composerFloatingLayerProps}
        onOpenChange={(open) => {
          // Someone may have signed in or out elsewhere since this was read.
          if (open) void query.reload();
        }}
        renderTrigger={(triggerProps) => (
          <ComposerControl
            {...triggerProps}
            size={size}
            disabled={saving}
            data-model-account-picker={label}
            aria-label={`${data.providerName} account: ${label}`}
          >
            <ComposerControlIcon icon={KeyRoundIcon} size={size} />
            <span data-composer-control-label className="max-w-32 truncate">
              {label}
            </span>
            <ComposerControlChevron size={size} />
          </ComposerControl>
        )}
        groups={[
          draft
            ? { kind: "heading" as const, id: "title", title }
            : {
                kind: "choice" as const,
                id: "default",
                title,
                label: title,
                value,
                onChange,
                options: [
                  {
                    value: DEFAULT,
                    label:
                      data.via === "parent"
                        ? "Same as the parent thread"
                        : "Default",
                    attributes: { "data-model-account": "default" },
                    endContent: (
                      <Detail>
                        {data.via === "parent"
                          ? (used?.label ?? null)
                          : defaultUse}
                      </Detail>
                    ),
                  },
                ],
              },
          ...(mine.length > 0
            ? [
                {
                  kind: "choice" as const,
                  id: "yours",
                  title: "Yours",
                  label: "Your accounts",
                  value,
                  onChange,
                  options: mine.map(option),
                },
              ]
            : []),
          ...(theirs.length > 0
            ? [
                {
                  kind: "choice" as const,
                  id: "workspace",
                  title: "Workspace",
                  label: "Workspace accounts",
                  value,
                  onChange,
                  options: theirs.map(option),
                },
              ]
            : []),
        ]}
      />
    </>
  );
}
