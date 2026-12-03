/**
 * Do Code's own: the model providers a person, or a workspace, is signed in to. One page for
 * both: "You > Models" is the person's own sign-ins, "Workspace > Models" the chosen
 * workspace's, which its owners and admins keep and its members may look at.
 */
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { ListItem } from "@astryxdesign/core/List";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Spinner } from "@astryxdesign/core/Spinner";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { toastManager } from "~/toasts";
import { refreshAppSettings } from "../../state/appSettings";
import { DefaultModelRow, type AccountModelOption } from "./DefaultModelRow";
import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { Mark } from "./MachinesConfirm";
import {
  ModelKeyDialog,
  ModelSignInFlowDialog,
  type ModelProvider,
  type ModelProviderMethod,
  type ModelSignIn,
  type ModelSignInHolder,
  type ModelSignInScope,
} from "./ModelSignInsDialogs";
import { ConfirmDialogFrame } from "./PluginsConfirmDialog";
import { TaskDialog } from "./settingsDialog";
import { workspaceLabel, type DoCodeWorkspaces } from "./workspaces";

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Personal" on a "Workspace" page: what a workspace holds for its members is the person's own. */
export function PersonalWorkspaceNote({
  what,
  to,
}: {
  readonly what: string;
  readonly to: "/settings/models" | "/settings/credentials";
}) {
  const router = useRouter();
  return (
    <SettingsNote>
      Personal is your own workspace, with nobody else in it: there is nothing to share. Keep your
      own {what} under{" "}
      <Link
        href={to}
        onClick={(event) => {
          event.preventDefault();
          void router.navigate({ to });
        }}
      >
        You, {to === "/settings/models" ? "Models" : "Credentials"}
      </Link>
      , or choose a team above.
    </SettingsNote>
  );
}

/** What an account is called on a row: its name, and the provider's where that is not it. */
export const accountTitle = (signIn: Pick<ModelSignIn, "label" | "name">) =>
  signIn.label === signIn.name ? signIn.name : `${signIn.label} · ${signIn.name}`;

function SignInRow({
  signIn,
  several,
  models,
  modelsKnown,
  disabledReason,
  onSignOut,
  onRename,
  onMakeDefault,
}: {
  readonly signIn: ModelSignIn;
  /** The holder has more than one account with the provider. */
  readonly several: boolean;
  readonly models: ReadonlyArray<AccountModelOption>;
  readonly modelsKnown: boolean;
  readonly disabledReason: string | null;
  readonly onSignOut: () => void;
  readonly onRename: () => void;
  readonly onMakeDefault: () => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = `sign-in-models-${signIn.scope}-${signIn.accountId}`;
  const title = accountTitle(signIn);
  return (
    <ListItem
      data-docode-sign-in={signIn.provider}
      data-docode-account={signIn.accountId}
      align="start"
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span role="heading" aria-level={3} className="truncate font-medium text-foreground">
            {title}
          </span>
          <Mark variant="neutral">
            {signIn.kind === "key" ? "Key" : signIn.subscription ? "Subscription" : "Account"}
          </Mark>
          {several && signIn.default ? <Mark variant="info">Default</Mark> : null}
        </span>
      }
      description={
        <span className="flex flex-col gap-2">
          <span>
            {count(signIn.models, "model", "models")}. Signed in by {signIn.by.name} on{" "}
            {day(signIn.at)}.
            {signIn.subscription ? " Paid by the month: nothing is charged by the token." : ""}
          </span>
          {open ? (
            <span id={listId} className="block">
              {!modelsKnown ? (
                <span className="flex items-center gap-2">
                  <Spinner size="sm" /> Loading
                </span>
              ) : models.length === 0 ? (
                signIn.scope === "workspace" ? (
                  `You are offered ${signIn.name}'s models through your own sign-in to it, which comes first.`
                ) : (
                  "None of its models are offered at the moment."
                )
              ) : (
                <ul
                  aria-label={`${signIn.name} models`}
                  className="grid max-h-56 gap-x-6 gap-y-1 overflow-y-auto rounded-lg border border-border bg-muted px-3 py-2 sm:grid-cols-2"
                >
                  {models.map((model) => (
                    <li key={model.id} className="truncate" title={model.id}>
                      {model.name}
                    </li>
                  ))}
                </ul>
              )}
            </span>
          ) : null}
        </span>
      }
      endContent={
        <span className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-controls={listId}
            label={`${open ? "Hide" : "Show"} ${title} models`}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Hide models" : "Show models"}
          </Button>
          <DisabledReason reason={disabledReason}>
            <MoreMenu
              size="sm"
              alignment="end"
              label={`More actions for ${title}`}
              isDisabled={disabledReason !== null}
              items={[
                ...(several && !signIn.default
                  ? [{ label: "Make default", onClick: onMakeDefault }]
                  : []),
                { label: "Rename", onClick: onRename },
                { type: "divider" as const },
                { label: "Sign out", variant: "destructive" as const, onClick: onSignOut },
              ]}
            />
          </DisabledReason>
        </span>
      }
    />
  );
}

function ProviderRow({
  provider,
  signedIn,
  disabledReason,
  onChoose,
}: {
  readonly provider: ModelProvider;
  readonly signedIn: boolean;
  readonly disabledReason: string | null;
  readonly onChoose: (method: ModelProviderMethod) => void;
}) {
  return (
    <ListItem
      data-docode-provider={provider.id}
      label={provider.name}
      description={`${provider.methods.map((method) => method.label).join(", or ")}${
        signedIn
          ? ". Signed in: signing in again adds another account, which a thread can choose in the composer."
          : ""
      }`}
      endContent={
        <span className="flex shrink-0 items-center gap-2">
          {provider.methods.map((method) => (
            <DisabledReason key={method.kind} reason={disabledReason}>
              <Button
                size="sm"
                isDisabled={disabledReason !== null}
                label={
                  method.kind === "key"
                    ? `Use ${signedIn ? "another" : "a"} key for ${provider.name}`
                    : signedIn
                      ? `Sign in to another ${provider.name} account`
                      : `Sign in to ${provider.name}`
                }
                onClick={() => onChoose(method)}
              >
                {method.kind === "key"
                  ? signedIn
                    ? "Add a key"
                    : "Use a key"
                  : signedIn
                    ? "Add an account"
                    : "Sign in"}
              </Button>
            </DisabledReason>
          ))}
        </span>
      }
    />
  );
}

type Chosen = { readonly provider: ModelProvider; readonly method: ModelProviderMethod };

function SignIns({
  scope,
  state,
}: {
  readonly scope: ModelSignInScope;
  readonly state: DoCodeWorkspaces;
}) {
  const workspace = state.workspace;
  const workspaceId = scope === "workspace" ? (workspace?.id ?? null) : null;
  const holder: ModelSignInHolder = workspaceId === null ? { scope } : { scope, workspaceId };
  const key = `${scope}:${workspaceId ?? "me"}`;
  const workspaceName = workspace ? workspaceLabel(workspace) : "this workspace";
  const disabledReason = scope === "workspace" ? state.adminOnlyReason : null;

  const signIns = useApiQuery<{ signIns: ModelSignIn[] }>(`sign-ins:${key}`, (signal) =>
    api.get("/model-access/sign-ins", { query: { ...holder }, signal }),
  );
  const providers = useApiQuery<{ providers: ModelProvider[] }>("providers", (signal) =>
    api.get("/model-access/providers", { signal }),
  );
  const offered = useApiQuery<{ models: AccountModelOption[] }>(`models:${key}`, (signal) =>
    api.get("/models", { query: { workspaceId }, signal }),
  );

  const [showAll, setShowAll] = useState(false);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [leaving, setLeaving] = useState<ModelSignIn | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<ModelSignIn | null>(null);

  const list = signIns.data?.signIns ?? [];
  const signedInTo = new Set(list.map((signIn) => signIn.provider));
  const all = providers.data?.providers ?? [];
  // The featured providers first, the rest a press away; where none is featured, all of them.
  const featured = all.filter((provider) => provider.featured);
  const shortened = featured.length > 0 && featured.length < all.length;
  const shown = showAll || !shortened ? all : featured;
  const modelsOf = (signIn: ModelSignIn) =>
    (offered.data?.models ?? []).filter(
      (model) => model.source === scope && model.provider === signIn.name,
    );
  const accountsWith = (provider: string) =>
    list.filter((signIn) => signIn.provider === provider).length;

  const refresh = () => {
    // What the composer offers changes with the accounts: its models are read again too.
    refreshAppSettings();
    return Promise.all([signIns.reload(), offered.reload()]);
  };

  const signedIn = (provider: ModelProvider, signIn: ModelSignIn | undefined) => {
    // A second account is given a name of its own at once, to tell it apart in the composer.
    const another = signIn !== undefined && signedInTo.has(provider.id);
    setChosen(null);
    toastManager.add({ type: "success", title: `Signed in to ${provider.name}` });
    if (another) setRenaming(signIn);
    void refresh();
  };

  const makeDefault = async (signIn: ModelSignIn) => {
    try {
      await api.patch("/model-access/sign-ins/account", {
        ...holder,
        accountId: signIn.accountId,
        default: true,
      });
      await refresh();
    } catch (cause) {
      toastManager.add({ type: "error", title: errorMessage(cause) });
    }
  };

  const signOut = async (signIn: ModelSignIn) => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await api.delete("/model-access/sign-ins", {
        query: { ...holder, provider: signIn.provider, accountId: signIn.accountId },
      });
      setLeaving(null);
      await refresh();
    } catch (cause) {
      setSignOutError(errorMessage(cause));
    }
    setSigningOut(false);
  };

  return (
    <>
      <SettingsNote>
        {scope === "personal"
          ? "A sign-in here is yours alone. Threads you start use it, in any workspace, and what they use is billed to your subscription or key. It is used before a workspace's sign-in and before this server's own key. With several accounts at one provider, threads use the default, and the composer can choose another for a thread."
          : `A sign-in here is used by the threads of every member of ${workspaceName}, and what they use is billed to the subscription or key it was made with. A member's own sign-in to the same provider is used first.`}
      </SettingsNote>

      <SettingsSection title="Signed in">
        <SettingsError>{signIns.error?.message}</SettingsError>
        {signIns.data === undefined ? (
          signIns.error ? null : (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          )
        ) : list.length === 0 ? (
          <SettingsEmptyRow>
            {scope === "personal"
              ? "You are not signed in to a provider. Your threads use your workspace's sign-ins, or this server's own key."
              : `${workspaceName} is not signed in to a provider.`}
          </SettingsEmptyRow>
        ) : (
          <SettingsList>
            {list.map((signIn) => (
              <SignInRow
                key={signIn.accountId}
                signIn={signIn}
                several={accountsWith(signIn.provider) > 1}
                models={modelsOf(signIn)}
                modelsKnown={offered.data !== undefined}
                disabledReason={disabledReason}
                onSignOut={() => {
                  setSignOutError(null);
                  setLeaving(signIn);
                }}
                onRename={() => setRenaming(signIn)}
                onMakeDefault={() => void makeDefault(signIn)}
              />
            ))}
          </SettingsList>
        )}
      </SettingsSection>

      <SettingsSection
        title="Sign in to a provider"
        headerAction={
          shortened ? (
            <Button
              size="sm"
              variant="ghost"
              label={showAll ? "Show fewer" : `Show all ${all.length} providers`}
              onClick={() => setShowAll((value) => !value)}
            />
          ) : null
        }
      >
        <SettingsError>{providers.error?.message}</SettingsError>
        {providers.data === undefined && !providers.error ? (
          <SettingsEmptyRow>Loading</SettingsEmptyRow>
        ) : null}
        {shown.length === 0 ? null : (
          <SettingsList>
            {shown.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                signedIn={signedInTo.has(provider.id)}
                disabledReason={disabledReason}
                onChoose={(method) => setChosen({ provider, method })}
              />
            ))}
          </SettingsList>
        )}
      </SettingsSection>

      {chosen !== null && chosen.method.kind === "key" ? (
        <ModelKeyDialog
          provider={chosen.provider}
          method={chosen.method}
          holder={holder}
          workspaceName={workspaceName}
          onClose={() => setChosen(null)}
          onDone={(signIn) => signedIn(chosen.provider, signIn)}
        />
      ) : null}
      {chosen !== null && chosen.method.kind === "subscription" ? (
        <ModelSignInFlowDialog
          provider={chosen.provider}
          method={chosen.method}
          holder={holder}
          workspaceName={workspaceName}
          onClose={() => setChosen(null)}
          onDone={(signIn) => signedIn(chosen.provider, signIn)}
        />
      ) : null}
      {renaming !== null ? (
        <RenameAccountDialog
          signIn={renaming}
          holder={holder}
          onClose={() => setRenaming(null)}
          onDone={() => {
            setRenaming(null);
            void refresh();
          }}
        />
      ) : null}

      <ConfirmDialogFrame
        open={leaving !== null}
        title={`Sign out of ${leaving === null ? "" : accountTitle(leaving)}?`}
        description={`${
          scope === "personal"
            ? `Your threads stop using your ${leaving?.name} ${leaving?.kind === "key" ? "key" : "sign-in"}. A thread set to one of its models fails on its next message unless your workspace or this server offers the model too.`
            : `Threads in ${workspaceName} stop using this ${leaving?.kind === "key" ? "key" : "sign-in"}. A thread set to one of its models fails on its next message unless its owner or this server offers the model too.`
        } The stored ${leaving?.kind === "key" ? "key" : "sign-in"} is deleted.`}
        action="Sign out"
        busy={signingOut}
        error={signOutError}
        onAction={() => {
          if (leaving !== null) void signOut(leaving);
        }}
        onClose={() => setLeaving(null)}
      />
    </>
  );
}

/** Name an account, so that it can be told apart from the provider's other ones. */
function RenameAccountDialog({
  signIn,
  holder,
  onClose,
  onDone,
}: {
  readonly signIn: ModelSignIn;
  readonly holder: ModelSignInHolder;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [label, setLabel] = useState(signIn.label);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const name = label.trim();
    if (name === "") return;
    setSaving(true);
    setError(null);
    try {
      await api.patch("/model-access/sign-ins/account", {
        ...holder,
        accountId: signIn.accountId,
        label: name,
      });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };
  return (
    <TaskDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title={`Name this ${signIn.name} account`}
      subtitle="The name is what the composer shows when you choose which account a thread uses."
      onSubmit={() => void save()}
      footer={
        <>
          <Button variant="ghost" label="Cancel" isDisabled={saving} onClick={onClose} />
          <Button
            type="submit"
            variant="primary"
            label="Save"
            isLoading={saving}
            isDisabled={label.trim() === ""}
          />
        </>
      }
    >
      <TextInput
        label="Name"
        hasAutoFocus
        placeholder="Work Max"
        value={label}
        onChange={(value) => setLabel(value.slice(0, 60))}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </TaskDialog>
  );
}

export function ModelSignInsPage({ scope }: { readonly scope: ModelSignInScope }) {
  return (
    <DoCodeSettingsPage scope={scope === "personal" ? "you" : "workspace"}>
      {(state) =>
        scope === "workspace" && state.workspace?.kind === "personal" ? (
          <PersonalWorkspaceNote what="sign-ins" to="/settings/models" />
        ) : (
          <>
            {scope === "personal" && state.me !== null ? (
              <SettingsSection title="New threads">
                <DefaultModelRow me={state.me} reload={state.reload} />
              </SettingsSection>
            ) : null}
            <SignIns key={`${scope}:${state.workspace?.id ?? ""}`} scope={scope} state={state} />
          </>
        )
      }
    </DoCodeSettingsPage>
  );
}
