/**
 * Do Code's own: the signed-in person. Their picture (`users.setPicture`), their name (Better
 * Auth's `update-user`), their email,
 * the model new threads of theirs start with (`users.updateDefaults`), the GitHub account
 * they may sign in with (Better Auth's `link-social` and `unlink-account`), and signing out.
 */
import { LogOutIcon } from "~/lib/icons";
import { useEffect, useMemo, useRef, useState } from "react";

import { Avatar } from "@astryxdesign/core/Avatar";
import { Button } from "@astryxdesign/core/Button";
import { Selector, type SelectorOptionType } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";

import { GitHubIcon } from "../Icons";
import { forgetPushOnSignOut } from "../../doCodePush";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary";
import { account, api, errorMessage, useApiQuery } from "./api";
import { refreshWorkspaces } from "./people/store";
import { preparePicture } from "./picture";
import { oauthErrorOf, withoutOAuthError } from "./signInBounce";
import {
  DoCodeSettingsPage,
  SettingsError,
  SettingsRow,
  SettingsSection,
} from "./DoCodeSettingsPage";
import type { CurrentUser, DoCodeWorkspaces } from "./workspaces";
import { refreshAppSettings } from "../../state/appSettings";

/** A model as `models.list` offers it; see `ModelOption` in the protocol. */
export interface AccountModelOption {
  readonly id: string;
  readonly name: string;
  readonly provider?: string;
  readonly source?: "personal" | "workspace" | "deployment";
}

interface OfferedModels {
  readonly models: ReadonlyArray<AccountModelOption>;
  readonly default: string;
}

const SERVER_DEFAULT = "__server-default__";

const SOURCE_LABELS: Record<NonNullable<AccountModelOption["source"]>, string> = {
  personal: "your sign-in",
  workspace: "your workspace's sign-in",
  deployment: "this server",
};

/** The models in the order they came, under the provider and sign-in each comes from. */
function groupModels(models: ReadonlyArray<AccountModelOption>) {
  const groups = new Map<string, { label: string; models: AccountModelOption[] }>();
  for (const model of models) {
    const provider = model.provider ?? "This server";
    const label =
      model.provider !== undefined && model.source !== undefined
        ? `${provider}, ${SOURCE_LABELS[model.source]}`
        : provider;
    const group = groups.get(label) ?? { label, models: [] };
    group.models.push(model);
    groups.set(label, group);
  }
  return [...groups.values()];
}

async function signOut(): Promise<void> {
  try {
    // The server forgets this browser first: notifications are the person's who is leaving.
    await forgetPushOnSignOut();
    await account.post("/sign-out");
  } finally {
    // A full load, so that nothing of the signed-in person stays in memory.
    window.location.assign("/login");
  }
}

/**
 * Their picture: their GitHub account's by default, one of their own, or none (their initials).
 * The menus, messages and member lists that show it read it again once it changes.
 */
function PictureRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "github" | "none" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fromGithub = me.image !== null && me.image === me.githubImage;

  const put = async (
    which: "upload" | "github" | "none",
    body: () => Promise<Record<string, string>>,
  ) => {
    setBusy(which);
    setError(null);
    try {
      await api.put<CurrentUser>("/users/me/picture", await body());
      await Promise.all([reload(), refreshWorkspaces()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(null);
  };

  const description = fromGithub
    ? "Your GitHub picture, shown beside your messages and threads."
    : me.githubImage !== null
      ? "Shown beside your messages and threads. Your GitHub picture is used unless you choose one."
      : "Shown beside your messages and threads. Link GitHub below to use its picture, or upload one.";

  return (
    <SettingsRow
      title="Picture"
      description={description}
      status={
        error ? (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        ) : null
      }
      control={
        <div className="flex items-center gap-2" data-docode-picture={fromGithub ? "github" : me.image !== null ? "own" : "none"}>
          <Avatar
            size="md"
            name={me.name.trim() || me.email}
            tooltip={false}
            {...(me.image !== null ? { src: me.image } : {})}
          />
          <input
            ref={input}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file === undefined) return;
              void put("upload", async () => ({ picture: "own", ...(await preparePicture(file)) }));
            }}
          />
          <Button
            size="sm"
            label="Upload"
            isLoading={busy === "upload"}
            isDisabled={busy !== null}
            onClick={() => input.current?.click()}
          />
          {me.githubImage !== null && !fromGithub ? (
            <Button
              size="sm"
              label="Use GitHub's"
              icon={<GitHubIcon aria-hidden className="size-4" />}
              isLoading={busy === "github"}
              isDisabled={busy !== null}
              onClick={() => void put("github", async () => ({ picture: "github" }))}
            />
          ) : null}
          {me.image !== null ? (
            <Button
              size="sm"
              variant="ghost"
              label="Remove"
              isLoading={busy === "none"}
              isDisabled={busy !== null}
              onClick={() => void put("none", async () => ({ picture: "none" }))}
            />
          ) : null}
        </div>
      }
    />
  );
}

function NameRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(me.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(me.name), [me.name]);
  const name = draft.trim();
  const changed = name !== me.name;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await account.post("/update-user", { name });
      await Promise.all([reload(), refreshWorkspaces()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  return (
    <SettingsRow
      title="Name"
      description="What other people in your workspaces see beside your threads and messages."
      status={
        error ? (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        ) : null
      }
      control={
        <form
          className="flex w-full items-center gap-2 sm:w-auto"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed && name.length > 0 && !saving) void save();
          }}
        >
          <TextInput
            size="sm"
            label="Name"
            isLabelHidden
            containerClassName="w-full sm:w-56"
            autoComplete="name"
            value={draft}
            onChange={(value) => setDraft(value.slice(0, 120))}
          />
          <Button
            type="submit"
            size="sm"
            label="Save"
            isLoading={saving}
            isDisabled={!changed || name.length === 0}
          />
        </form>
      }
    />
  );
}

function DefaultModelRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const offered = useApiQuery<OfferedModels>("models", (signal) => api.get("/models", { signal }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const models = offered.data?.models ?? [];
  const groups = useMemo(() => groupModels(models), [models]);
  const chosen = me.defaults.model;
  const nameOf = (id: string) => models.find((model) => model.id === id)?.name ?? id;
  const serverDefault = offered.data ? nameOf(offered.data.default) : null;
  const serverDefaultLabel =
    serverDefault === null ? "Server default" : `Server default (${serverDefault})`;
  // A choice whose sign-in has since gone is still what is saved, so it is still shown.
  const chosenIsOffered = chosen === null || models.some((model) => model.id === chosen);
  const options: SelectorOptionType[] = [
    { value: SERVER_DEFAULT, label: serverDefaultLabel },
    ...(!chosenIsOffered && chosen !== null ? [{ value: chosen, label: chosen }] : []),
    ...groups.map((group) => ({
      type: "section" as const,
      title: group.label,
      options: group.models.map((model) => ({ value: model.id, label: model.name })),
    })),
  ];

  const save = async (model: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await api.patch<CurrentUser>("/users/me/defaults", { model });
      await reload();
      // A new thread's model follows this default where none is chosen (state/appSettings.ts).
      refreshAppSettings();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  return (
    <SettingsRow
      title="Default model"
      description="The model a new thread of yours starts with. You can still choose another in the thread. The server default follows what you and your workspace are signed in to."
      status={
        (error ?? offered.error?.message) ? (
          <span className="text-destructive" role="alert">
            {error ?? offered.error?.message}
          </span>
        ) : offered.data && !chosenIsOffered ? (
          "This model is no longer offered to you. New threads use the server default until you choose another."
        ) : null
      }
      control={
        <Selector
          presentation="adaptive"
          label="Default model"
          isLabelHidden
          size="sm"
          width={288}
          value={chosen ?? SERVER_DEFAULT}
          isDisabled={saving || offered.data === undefined}
          options={options}
          renderValue={(option) =>
            option.value === SERVER_DEFAULT ? serverDefaultLabel : nameOf(option.value)
          }
          onChange={(value) => {
            const next = value === SERVER_DEFAULT ? null : value;
            if (next !== chosen) void save(next);
          }}
        />
      }
    />
  );
}

/**
 * Whether people in a channel steer the sessions this person pays for (`users.setOthersSteer`).
 * Off, their replies in such a thread are posted and not sent to the session, and the thread
 * says so once.
 */
function OthersSteerRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [on, setOn] = useState(me.othersSteer);
  useEffect(() => setOn(me.othersSteer), [me.othersSteer]);
  const save = async (next: boolean) => {
    setSaving(true);
    setError(null);
    setOn(next);
    try {
      await api.put("/users/me/others-steer", { othersSteer: next });
      await reload();
    } catch (cause) {
      setOn(!next);
      setError(errorMessage(cause));
    }
    setSaving(false);
  };
  return (
    <SettingsRow
      title="People in a channel can steer sessions I pay for"
      description="Replies by others in the thread of a session you pay for reach it. Off, they are still posted, and only yours reach it."
      status={
        error === null ? null : (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        )
      }
      control={
        <Switch
          size="sm"
          label="People in a channel can steer sessions I pay for"
          isLabelHidden
          value={on}
          isDisabled={saving}
          onChange={(checked) => void save(checked)}
        />
      }
    />
  );
}

/** One of the ways a person signs in, as Better Auth's `list-accounts` answers it. */
interface SignInAccount {
  /** Better Auth's own id for the link, which unlinking names. */
  readonly id: string;
  /** `credential` for the email and password, else the provider: `github`. */
  readonly providerId: string;
  readonly createdAt: string;
}

/**
 * What a link that failed came back to this page with, read from the address once and taken
 * out of it: the row may be drawn more than once while the page loads, and each time says it.
 */
let cameBackWith: string | null | undefined;
function linkError(): string | null {
  if (cameBackWith === undefined) {
    cameBackWith = oauthErrorOf(window.location.search);
    const rest = withoutOAuthError(window.location.search);
    if (rest !== window.location.search) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest}`);
    }
  }
  return cameBackWith;
}

/**
 * Signing in with GitHub, for someone who signed up with a password: they link their GitHub
 * account here, signed in, and "Continue with GitHub" on the sign-in page is them from then on.
 * Shown only where the deployment has a GitHub OAuth app.
 */
function GitHubSignInRow({ reload }: { readonly reload: () => Promise<void> }) {
  const methods = useApiQuery("auth-methods", (signal) =>
    fetch(resolvePrimaryEnvironmentHttpUrl("/api/auth-methods"), { signal, credentials: "include" })
      .then((response) => (response.ok ? response.json() : {}))
      .then((body: { github?: unknown }) => ({ github: body.github === true })),
  );
  const accounts = useApiQuery("list-accounts", () =>
    account.get<ReadonlyArray<SignInAccount>>("/list-accounts"),
  );
  // A link that failed comes back to this page with GitHub's or Better Auth's error.
  const [error, setError] = useState<string | null>(linkError);
  const [busy, setBusy] = useState(false);

  if (methods.data?.github !== true) return null;
  const linked = accounts.data?.find((entry) => entry.providerId === "github");
  const here = `${window.location.origin}${window.location.pathname}`;

  const link = async () => {
    setBusy(true);
    setError(null);
    cameBackWith = null;
    let url: string | null = null;
    try {
      const answer = await account.post<{ url?: string }>("/link-social", {
        provider: "github",
        callbackURL: here,
        errorCallbackURL: here,
        disableRedirect: true,
      });
      url = typeof answer?.url === "string" ? answer.url : null;
      if (url === null) setError("The server gave no address for GitHub.");
    } catch (cause) {
      setError(errorMessage(cause));
    }
    // GitHub's own page, in this tab: it comes back here with the account linked.
    if (url !== null) window.location.assign(url);
    else setBusy(false);
  };

  const unlink = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await account.post("/unlink-account", { accountId: id });
      // A GitHub picture goes with the account, unless the person chose one of their own.
      await Promise.all([accounts.reload(), reload(), refreshWorkspaces()]);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const problem = error ?? accounts.error?.message ?? null;
  return (
    <SettingsRow
      title="Sign in with GitHub"
      description={
        linked
          ? "“Continue with GitHub” on the sign-in page signs you in to this account. Your email and password still work."
          : "Link your GitHub account, and “Continue with GitHub” on the sign-in page signs you in to this account. This is apart from the GitHub connection that pushes for your threads."
      }
      status={
        problem ? (
          <span className="text-destructive" role="alert">
            {problem}
          </span>
        ) : linked ? (
          <span data-docode-github-sign-in="linked">
            Linked since {new Date(linked.createdAt).toLocaleDateString()}.
          </span>
        ) : null
      }
      control={
        accounts.data === undefined ? (
          <Spinner size="sm" />
        ) : linked ? (
          <Button
            size="sm"
            label="Unlink"
            isDisabled={busy}
            onClick={() => void unlink(linked.id)}
          />
        ) : (
          <Button
            size="sm"
            label="Link GitHub"
            icon={<GitHubIcon aria-hidden className="size-4" />}
            isDisabled={busy}
            onClick={() => void link()}
          />
        )
      }
    />
  );
}

function AccountSections({ state }: { readonly state: DoCodeWorkspaces }) {
  const [signingOut, setSigningOut] = useState(false);
  const me = state.me;
  if (me === null) return <SettingsError>{state.error}</SettingsError>;
  return (
    <>
      <SettingsSection title="Profile">
        <PictureRow me={me} reload={state.reload} />
        <NameRow me={me} reload={state.reload} />
        <SettingsRow
          title="Email"
          description="The address you sign in with. It cannot be changed here."
          control={
            <span
              className="min-w-0 truncate text-sm text-muted-foreground"
              data-docode-account-email
            >
              {me.email}
            </span>
          }
        />
        <GitHubSignInRow reload={state.reload} />
      </SettingsSection>
      <SettingsSection title="New threads">
        <DefaultModelRow me={me} reload={state.reload} />
      </SettingsSection>
      <SettingsSection title="Channels">
        <OthersSteerRow me={me} reload={state.reload} />
      </SettingsSection>
      <SettingsSection title="Session">
        <SettingsRow
          title="Sign out"
          description="Signs you out of Do Code in this browser. Threads that are running keep running."
          control={
            <Button
              size="sm"
              label="Sign out"
              icon={<LogOutIcon className="size-4" />}
              isLoading={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOut();
              }}
            />
          }
        />
      </SettingsSection>
    </>
  );
}

export function AccountSettings() {
  return (
    <DoCodeSettingsPage scope="you">
      {(state) => <AccountSections state={state} />}
    </DoCodeSettingsPage>
  );
}
