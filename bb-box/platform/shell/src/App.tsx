import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import {
  api,
  CallFailed,
  clearSignedOutNotice,
  signedOutNotice,
  type AppInfo,
  type Link,
  type Me,
  type Person,
  type SignUp,
} from "./api.ts";
import { AppFrame, tellFramesSignedOut } from "./AppFrame.tsx";
import { CheckIcon, CopyIcon } from "./icons.tsx";
import { PhoneBar, Rail, usePhone } from "./Rail.tsx";

/**
 * The browser's own checks on a field (required, a least length), which Astryx's TextInput does
 * not name but hands to its input with any other attribute.
 */
const checks = (attributes: InputHTMLAttributes<HTMLInputElement>) => attributes as object;

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

/** The setup or invitation link the page was opened with, if any. */
const linkInPath = (): Link | undefined => {
  const match = /^\/(setup|join)\/([^/]+)$/.exec(location.pathname);
  if (match === null) return undefined;
  try {
    const token = decodeURIComponent(match[2]!);
    return { kind: match[1] === "setup" ? "setup" : "invitation", token };
  } catch {
    return { kind: match[1] === "setup" ? "setup" : "invitation", token: "" };
  }
};

/**
 * The app and its own address an address shows (`/a/<app-id>/<path>?<query>#<fragment>`: the
 * app's is `/<path>?<query>#<fragment>`), or undefined for the shell's own pages.
 */
export const appInPath = (address: string) => {
  const url = new URL(address, "http://shell");
  const match = /^\/a\/([a-z0-9-]+)(\/.*)?$/.exec(url.pathname);
  // The query and fragment as written: a bare `?` or `#` included.
  const rest = url.href.slice(url.origin.length + url.pathname.length);
  return match === null ? undefined : { id: match[1]!, path: `${match[2] ?? "/"}${rest}` };
};

/** Where the shell is: its path, query and fragment (a bare `?` or `#` included). */
const here = () => location.href.slice(location.origin.length);

/** bb box's own settings, at their own address. */
const settingsPath = "/settings";

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (error) {
      if (error instanceof CallFailed && error.status === 401) setMe(null);
      else setFailure(messageOf(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const signedIn = useCallback(async () => {
    if (linkInPath() !== undefined) history.replaceState(null, "", "/");
    await load();
  }, [load]);

  if (failure !== undefined) return <PageError message={failure} />;
  if (me === undefined) return null;
  if (me === null) return <SignedOut onSignedIn={signedIn} />;
  return <Workspace me={me} onSignedOut={() => setMe(null)} />;
}

/** A page before the workspace: one small card on the body wash, as Do Code's sign-in. */
function CardPage({ children }: { children: ReactNode }) {
  return (
    <main className="card-page">
      <div className="card-page-inner">
        <Card width="100%" maxWidth={400} padding={6} elevation="low">
          {children}
        </Card>
      </div>
    </main>
  );
}

function PageError({ message }: { message: string }) {
  return (
    <CardPage>
      <Banner status="error" role="alert" title={message} collapsible={false} />
    </CardPage>
  );
}

function SignedOut({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [link] = useState(linkInPath);
  const [notice] = useState(signedOutNotice);
  useEffect(clearSignedOutNotice, []);
  const [state, setState] = useState<SignUp | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState({ name: "", email: "", password: "" });
  const set = (field: keyof typeof values) => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  useEffect(() => {
    api.signUpState(link).then(setState, (failure) => setError(messageOf(failure)));
  }, [link]);

  if (state === undefined) return error === undefined ? null : <PageError message={error} />;

  const signingUp = state.signUp === "setup" || state.signUp === "invitation";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "");
    setError(undefined);
    setBusy(true);
    try {
      if (signingUp) {
        await api.signUp(
          { name: field("name"), email: field("email"), password: field("password") },
          link,
        );
      } else {
        await api.signIn({ email: field("email"), password: field("password") });
      }
      await onSignedIn();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  if (state.signUp === "needs-setup") {
    return (
      <CardPage>
        <Heading level={1} justify="center">
          Set up this workspace
        </Heading>
        <Text
          as="p"
          type="body"
          color="secondary"
          display="block"
          justify="center"
          className="lead"
        >
          Open the setup address printed where the platform was started. It makes the owner's
          account.
        </Text>
      </CardPage>
    );
  }

  const title =
    state.signUp === "setup"
      ? "Create the owner account"
      : state.signUp === "invitation"
        ? `Join ${state.workspace}`
        : "Sign in";

  return (
    <CardPage>
      <Heading level={1} justify="center">
        {title}
      </Heading>
      {state.signUp === "setup" && (
        <Text
          as="p"
          type="body"
          color="secondary"
          display="block"
          justify="center"
          className="lead"
        >
          You will own this workspace.
        </Text>
      )}
      {notice !== undefined && (
        <div role="status" className="notice">
          <Banner status="info" title={notice} collapsible={false} />
        </div>
      )}
      {state.signUp === "closed" && link?.kind === "invitation" && (
        <div className="notice">
          <Banner
            status="warning"
            title="This invitation link has been used or is not valid."
            collapsible={false}
          />
        </div>
      )}
      <form onSubmit={submit}>
        {signingUp && (
          <TextInput
            label="Name"
            isLabelHidden
            placeholder="Name"
            htmlName="name"
            autoComplete="name"
            {...checks({ required: true })}
            value={values.name}
            onChange={set("name")}
          />
        )}
        <TextInput
          label="Email"
          isLabelHidden
          placeholder="Email"
          htmlName="email"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          hasAutoCorrect={false}
          hasSpellCheck={false}
          {...checks({ required: true })}
          value={values.email}
          onChange={set("email")}
        />
        <TextInput
          label="Password"
          isLabelHidden
          placeholder="Password"
          htmlName="password"
          type="password"
          autoComplete={signingUp ? "new-password" : "current-password"}
          {...checks({ required: true, minLength: 8 })}
          value={values.password}
          onChange={set("password")}
        />
        {error && <Banner status="error" role="alert" title={error} collapsible={false} />}
        <Button
          label={signingUp ? "Create account" : "Sign in"}
          type="submit"
          variant="primary"
          width="100%"
          isLoading={busy}
        />
      </form>
    </CardPage>
  );
}

function Workspace({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [location_, setLocation] = useState(here);
  /** Whether the shell is at `/`, the workspace's first page, which opens once the apps are known. */
  const [atFirst, setAtFirst] = useState(() => location.pathname === "/");
  const phone = usePhone();

  useEffect(() => {
    // The workspace's first page is its first app with a frontend, or Settings when there is
    // none; its query and fragment as written, a bare `?` or `#` included, as `here()` reads them.
    const opened = (apps: AppInfo[]) => {
      setApps(apps);
      if (location.pathname !== "/") return setAtFirst(false);
      const first = apps[0];
      const path =
        (first === undefined ? settingsPath : `/a/${first.id}/`) +
        location.href.slice(location.origin.length + location.pathname.length);
      history.replaceState(null, "", path);
      setLocation(path);
      setAtFirst(false);
    };
    api.apps().then(
      ({ apps }) => opened(apps),
      () => opened([]),
    );
    const onPop = () => setLocation(here());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // One navigation state for the whole shell: the rail, the frame's own navigate (push or
  // replace) and back and forward all go through it, so a popstate is always seen as a change.
  const navigate = useCallback((path: string, replace = false) => {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
    setLocation(path);
  }, []);
  const go = (path: string) => navigate(path);

  const shown = appInPath(location_);
  const app = shown === undefined ? undefined : apps.find((candidate) => candidate.id === shown.id);
  const rail = {
    me,
    apps,
    open: shown?.id,
    go,
    signOut: () => void api.signOut().finally(() => tellFramesSignedOut().then(onSignedOut)),
  };

  return (
    <div className="shell" data-phone={phone ? "" : undefined}>
      {!phone && <Rail {...rail} />}
      <main className="sheet" data-app={app === undefined ? undefined : ""}>
        {atFirst ? null : shown === undefined ? (
          <SettingsPage me={me} onSignedOut={onSignedOut} />
        ) : app === undefined ? (
          apps.length > 0 && (
            <div className="page page-centered">
              <EmptyState
                title={`There is no app called ${shown.id} here.`}
                description="Pick an app from the rail."
                headingLevel={1}
              />
            </div>
          )
        ) : (
          <AppFrame
            key={app.id}
            app={app}
            me={me}
            path={shown.path}
            onNavigate={navigate}
            onSignedOut={onSignedOut}
          />
        )}
      </main>
      {phone && <PhoneBar {...rail} />}
    </div>
  );
}

/**
 * bb box's own settings: one page of sections, each a component of its own with its heading.
 * Members is the only one today; another is one more line here.
 */
function SettingsPage({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <Heading level={1}>Settings</Heading>
          <Text as="p" type="body" color="secondary">
            {me.workspace.name}
          </Text>
        </div>
        <MembersSection me={me} onSignedOut={onSignedOut} />
      </div>
    </div>
  );
}

function MembersSection({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [members, setMembers] = useState<Person[]>([]);
  const [link, setLink] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const isOwner = me.me.role === "owner";

  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      setError(undefined);
      try {
        await action();
      } catch (failure) {
        if (failure instanceof CallFailed && failure.status === 401) return onSignedOut();
        setError(messageOf(failure));
      }
    },
    [onSignedOut],
  );

  const refresh = useCallback(
    () => act(async () => setMembers((await api.members()).members)),
    [act],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section className="settings-section" aria-labelledby="settings-members">
      <div className="section-head">
        <Heading level={2} id="settings-members">
          Members
        </Heading>
        <Text as="p" type="body" color="secondary">
          Everyone in this workspace.
        </Text>
      </div>
      {error && <Banner status="error" role="alert" title={error} collapsible={false} />}
      <section className="section" aria-labelledby="members-people">
        <h3 className="section-title" id="members-people">
          People
        </h3>
        <div className="group group-list">
          <List hasDividers aria-labelledby="members-people">
            {members.map((person) => (
              <ListItem
                key={person.id}
                startContent={<Avatar name={person.name} size="sm" tooltip={false} />}
                label={person.name}
                description={person.email}
                endContent={
                  <span className="row-end">
                    <Badge label={person.role === "owner" ? "Owner" : "Member"} />
                    {isOwner && person.role === "owner" && <span className="remove-gap" />}
                    {isOwner && person.role !== "owner" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        width={84}
                        label={`Remove ${person.name}`}
                        onClick={() =>
                          act(async () => (await api.remove(person.id), await refresh()))
                        }
                      >
                        Remove
                      </Button>
                    )}
                  </span>
                }
              />
            ))}
          </List>
        </div>
      </section>
      {isOwner && (
        <section className="section" aria-labelledby="members-invite">
          <h3 className="section-title" id="members-invite">
            Invite
          </h3>
          <div className="group">
            <div className="row">
              <div className="row-text">
                <Text type="body" weight="medium">
                  Invitation link
                </Text>
                <Text type="supporting" color="secondary">
                  Whoever opens it can make an account here. It works once.
                </Text>
              </div>
              <div className="row-end">
                <Button
                  size="sm"
                  label="Create an invitation link"
                  // Not a clickAction: a busy button is named by an aria-label, which a
                  // search for the invitation link's field by its label would also find.
                  onClick={() =>
                    act(async () => {
                      setLink(location.origin + (await api.invite()).path);
                      setCopied(false);
                    })
                  }
                />
              </div>
            </div>
            {link && (
              <div className="row invitation">
                <TextInput
                  label="Invitation link"
                  isLabelHidden
                  isReadOnly
                  size="sm"
                  value={link}
                  onFocus={(event) => (event.currentTarget as HTMLInputElement).select()}
                />
                <Button
                  size="sm"
                  label="Copy"
                  icon={copied ? <CheckIcon /> : <CopyIcon />}
                  onClick={() =>
                    void navigator.clipboard?.writeText(link).then(() => setCopied(true))
                  }
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            )}
          </div>
        </section>
      )}
    </section>
  );
}
