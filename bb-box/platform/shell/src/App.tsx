import { Avatar } from "@astryxdesign/core/Avatar";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  ConfirmDialog,
  CopyLine,
  Group,
  Card,
  Sidebar,
  SidebarLayout,
  SidebarLink,
  SidebarSection,
  WorkspaceFoot,
  Mark,
  Page,
  Refusal,
  Row,
  Section,
  Sheet,
  UnderRow,
} from "@bb-box/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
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
  type WaysIn,
} from "./api.ts";
import { refusalOf } from "../../src/refusals.ts";
import { AppFrame, tellFramesSignedOut } from "./AppFrame.tsx";
import {
  type Appearance,
  showAppearance,
  useAppearance,
} from "./appearance.ts";
import { AppsSection } from "./Apps.tsx";
import { ApprovePage, approveInPath } from "./Approve.tsx";
import { CardPage } from "./Card.tsx";
import { ClientsSection } from "./Clients.tsx";
import { whileShown } from "./held.ts";
import { Home, WorkspaceSearch, useDirectory } from "./Home.tsx";
import {
  AppearanceIcon,
  GithubIcon,
  SearchIcon,
  MembersIcon,
  AppsIcon,
  KeyIcon,
  McpIcon,
  BackIcon,
  ForwardIcon,
} from "./icons.tsx";
import { TokensSection } from "./Tokens.tsx";
import { PhoneBar, Rail, usePhone } from "./Rail.tsx";

/**
 * The browser's own checks on a field (required, a least length), which Astryx's TextInput does
 * not name but hands to its input with any other attribute.
 */
const checks = (attributes: InputHTMLAttributes<HTMLInputElement>) =>
  attributes as object;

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
 * Why a trip to GitHub came back without signing in or connecting, when it did: the platform
 * sends the browser back with `?github=<code>` (src/refusals.ts). Read once, as the page opens,
 * and taken out of the address.
 */
const takeGitHubNotice = () => {
  const url = new URL(location.href);
  const code = url.searchParams.get("github");
  if (code === null) return undefined;
  url.searchParams.delete("github");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  return refusalOf(code);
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
  return match === null
    ? undefined
    : { id: match[1]!, path: `${match[2] ?? "/"}${rest}` };
};

/** Where the shell is: its path, query and fragment (a bare `?` or `#` included). */
const here = () => location.href.slice(location.origin.length);

/** An app's frame in the sheet: which app, and where in it. */
interface ShownFrame {
  readonly key: string;
  readonly app: AppInfo;
  readonly path: string;
}
/** The frame shown, whether its page has loaded, and the one kept beneath it meanwhile. */
interface FrameStack {
  readonly current?: ShownFrame | undefined;
  readonly loaded: boolean;
  readonly leaving?: ShownFrame | undefined;
}
/** How long, at most, the app shown before is kept beneath the next one while it loads. */
const leavingMs = 3000;

/** bb box's own settings, at their own address. */
const settingsPath = "/settings/sign-in";

/** The apps as first read, with the list's version, or undefined if they could not be read. */
type AppsPage = { apps: AppInfo[]; version: string };

/** How long the first drawing waits, at most, for the apps' icons. */
const iconsMs = 500;

/**
 * The page once its apps' icons are loaded (or after `iconsMs`): the rail and Home's cards are
 * first drawn with them, not filled in a moment later.
 */
const withIcons = async (page: AppsPage) => {
  const icons = page.apps.flatMap((app) =>
    app.icon === undefined
      ? []
      : [
          new Promise<void>((done) => {
            const image = new Image();
            image.onload = image.onerror = () => done();
            image.src = app.icon!;
          }),
        ],
  );
  await Promise.race([
    Promise.all(icons),
    new Promise((done) => setTimeout(done, iconsMs)),
  ]);
  return page;
};

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  /**
   * The apps, read with the session (not after it): the workspace is first drawn with its rail,
   * its cards and its app's frame in place, not empty and then filled in.
   */
  const [firstApps, setFirstApps] = useState<AppsPage | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [githubNotice] = useState(takeGitHubNotice);
  /** An MCP client's question this page was opened to answer, if it was. */
  const [approving] = useState(approveInPath);

  const load = useCallback(async () => {
    try {
      const apps = api.apps().then(withIcons, () => undefined);
      const signedIn = await api.me();
      showAppearance(signedIn.appearance);
      setFirstApps(await apps);
      // Signed in, and back from GitHub with something to say: Settings says it.
      if (githubNotice !== undefined && location.pathname === "/")
        history.replaceState(null, "", settingsPath);
      setMe(signedIn);
    } catch (error) {
      if (error instanceof CallFailed && error.status === 401) setMe(null);
      else setFailure(messageOf(error));
    }
  }, [githubNotice]);

  useEffect(() => {
    void load();
  }, [load]);

  const signedIn = useCallback(async () => {
    if (linkInPath() !== undefined) history.replaceState(null, "", "/");
    await load();
  }, [load]);

  if (failure !== undefined) return <PageError message={failure} />;
  if (me === undefined) return null;
  if (approving !== undefined)
    return (
      <ApprovePage
        id={approving}
        me={me}
        signIn={
          <SignedOut
            onSignedIn={signedIn}
            githubNotice={githubNotice}
            back={`/approve/${approving}`}
          />
        }
      />
    );
  if (me === null)
    return <SignedOut onSignedIn={signedIn} githubNotice={githubNotice} />;
  return (
    <Workspace
      me={me}
      firstApps={firstApps}
      githubNotice={githubNotice}
      onSignedOut={() => setMe(null)}
    />
  );
}

function PageError({ message }: { message: string }) {
  return (
    <CardPage>
      <Banner status="error" role="alert" title={message} collapsible={false} />
    </CardPage>
  );
}

function SignedOut({
  onSignedIn,
  githubNotice,
  back,
}: {
  onSignedIn: () => Promise<void>;
  /** Why the trip to GitHub this page came back from did not sign the person in. */
  githubNotice: string | undefined;
  /**
   * The page that asks about an MCP client, when sign-in is on the way there: a trip to GitHub
   * comes back to it.
   */
  back?: string;
}) {
  const [link] = useState(linkInPath);
  const [notice] = useState(signedOutNotice);
  useEffect(clearSignedOutNotice, []);
  const [state, setState] = useState<SignUp | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(githubNotice);
  const [busy, setBusy] = useState(false);
  /** On the way to GitHub. */
  const [leaving, setLeaving] = useState(false);
  const [values, setValues] = useState({ name: "", email: "", password: "" });
  const set = (field: keyof typeof values) => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  useEffect(() => {
    api
      .signUpState(link)
      .then(setState, (failure) => setError(messageOf(failure)));
  }, [link]);

  if (state === undefined)
    return error === undefined ? null : <PageError message={error} />;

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
          {
            name: field("name"),
            email: field("email"),
            password: field("password"),
          },
          link,
        );
      } else {
        await api.signIn({
          email: field("email"),
          password: field("password"),
        });
      }
      await onSignedIn();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  // To GitHub and back: signed in, or back here with a sentence (`githubNotice`).
  const withGitHub = async () => {
    setError(undefined);
    setLeaving(true);
    try {
      const { url } = await api.github("sign-in", link, back);
      location.assign(url);
    } catch (failure) {
      setError(messageOf(failure));
      setLeaving(false);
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
          Open the setup address printed where the platform was started. It
          makes the owner's account.
        </Text>
        {error && (
          <div className="notice">
            <Banner
              status="error"
              role="alert"
              title={error}
              collapsible={false}
            />
          </div>
        )}
      </CardPage>
    );
  }

  const title =
    state.signUp === "setup"
      ? "Set up this workspace"
      : state.signUp === "invitation"
        ? `Join ${state.workspace}`
        : "Sign in";

  return (
    <CardPage setup={state.signUp === "setup"}>
      <h1>{title}</h1>
      {state.signUp === "closed" && back === undefined && (
        <p className="entry-lead">
          With your email and password{state.github ? ", or with GitHub" : ""}.
        </p>
      )}
      {back !== undefined && state.signUp === "closed" && (
        <Text
          as="p"
          type="body"
          color="secondary"
          display="block"
          justify="center"
          className="lead"
        >
          An MCP client asks to connect. Sign in to answer it.
        </Text>
      )}
      {state.signUp === "setup" && (
        <Text
          as="p"
          type="body"
          color="secondary"
          display="block"
          justify="center"
          className="lead"
        >
          Make the owner’s account. You can invite the others next.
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
      <form id="account-form" onSubmit={submit}>
        {signingUp && (
          <TextInput
            label="Name"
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
          placeholder="you@example.com"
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
          description={signingUp ? "At least 8 characters." : undefined}
          htmlName="password"
          type="password"
          autoComplete={signingUp ? "new-password" : "current-password"}
          {...checks({ required: true, minLength: 8 })}
          value={values.password}
          onChange={set("password")}
        />
        {error && (
          <Banner
            status="error"
            role="alert"
            title={error}
            collapsible={false}
          />
        )}
        {state.signUp !== "setup" && (
          <Button
            label={signingUp ? "Create account" : "Sign in"}
            type="submit"
            variant="primary"
            width="100%"
            isLoading={busy}
          />
        )}
      </form>
      {state.signUp === "setup" && (
        <Button
          label="Create account"
          variant="primary"
          type="submit"
          form="account-form"
          isLoading={busy}
        />
      )}
      {state.github && (
        <div className="stack alternate">
          <span className="or">or</span>
          <Button
            label="Continue with GitHub"
            icon={<GithubIcon />}
            variant="secondary"
            width="100%"
            isLoading={leaving}
            onClick={() => void withGitHub()}
          />
        </div>
      )}
    </CardPage>
  );
}

function Workspace({
  me,
  firstApps,
  githubNotice,
  onSignedOut,
}: {
  me: Me;
  /** The apps as read with the session, if they could be. */
  firstApps: AppsPage | undefined;
  githubNotice: string | undefined;
  onSignedOut: () => void;
}) {
  const [apps, setApps] = useState<AppInfo[]>(firstApps?.apps ?? []);
  /** The list's version as last read: it changes each time an app is installed, replaced or removed. */
  const [appsVersion, setAppsVersion] = useState<string | undefined>(
    firstApps?.version,
  );
  const [location_, setLocation] = useState(here);
  const [search, setSearch] = useState(false);
  const openSearch = useCallback(() => setSearch(true), []);
  const home = location.pathname === "/";
  const directory = useDirectory(
    apps,
    search ? "search" : home ? "home" : undefined,
    onSignedOut,
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "k"
      ) {
        e.preventDefault();
        setSearch((was) => !was);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const phone = usePhone();
  /** The apps of the list as it was last drawn: a removed one is told from one that never was. */
  const known = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    // The list follows the apps as they are installed, replaced and removed: each read after
    // the first waits until the list is another than the one drawn.
    const stop = new AbortController();
    void (async () => {
      // The list read with the session is the one drawn: the next read waits for a change.
      let version: string | undefined = firstApps?.version;
      let first = firstApps === undefined;
      while (!stop.signal.aborted) {
        try {
          // Held only while the tab is shown (held.ts): a tab in the background holds no
          // connection, and is told what changed meanwhile as soon as it is shown.
          const page =
            version === undefined
              ? await api.apps(undefined, stop.signal)
              : await whileShown(stop.signal, (signal) =>
                  api.apps(version, signal),
                );
          if (page === undefined) continue;
          if (first || page.version !== version) setApps(page.apps);
          first = false;
          version = page.version;
          setAppsVersion(page.version);
        } catch (failure) {
          if (stop.signal.aborted) return;
          first = false;
          // Signed out: the frames and the next page say so; the list is not followed.
          if (failure instanceof CallFailed && failure.status === 401) return;
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      }
    })();
    const onPop = () => setLocation(here());
    window.addEventListener("popstate", onPop);
    return () => {
      stop.abort();
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  // One navigation state for the whole shell: the rail, the frame's own navigate (push or
  // replace) and back and forward all go through it, so a popstate is always seen as a change.
  const navigate = useCallback((path: string, replace = false) => {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
    setLocation(path);
  }, []);
  const go = (path: string) => navigate(path);

  // The app shown was removed: its frame is closed, and the workspace's first page shown.
  useEffect(() => {
    const ids = new Set(apps.map((app) => app.id));
    const shownNow = appInPath(here());
    if (
      shownNow !== undefined &&
      known.current.has(shownNow.id) &&
      !ids.has(shownNow.id)
    ) {
      navigate("/", true);
    }
    known.current = ids;
  }, [apps, navigate]);
  // A frame asks to open an app at its own address: only one this workspace runs.
  const openApp = useCallback(
    (id: string, address: string) => {
      if (!apps.some((candidate) => candidate.id === id)) return false;
      navigate(`/a/${id}${address}`);
      return true;
    },
    [apps, navigate],
  );

  const shown = appInPath(location_);
  const app =
    shown === undefined
      ? undefined
      : apps.find((candidate) => candidate.id === shown.id);

  // The app's frame, and the frame of the app shown before it while the new one loads: kept
  // beneath it, so that the sheet does not go blank between two apps (the new frame is clear
  // until its page paints over it), and dropped once the new page has loaded, or after a few
  // seconds (docs/protocol/4-frames.md, "Opening another app"). Another live version is other
  // files and another backend: its frame is loaded again, where it was, and the old version's
  // page is not kept, so that it does not go on calling the new backend
  // (docs/installing-apps.md, "What open pages see").
  const frame =
    app === undefined || shown === undefined
      ? undefined
      : { key: `${app.id}:${app.version}`, app, path: shown.path };
  const [stack, setStack] = useState<FrameStack>({ loaded: false });
  if (frame?.key !== stack.current?.key) {
    setStack({
      current: frame,
      loaded: false,
      // The one shown so far if its page had loaded, or else the one it was itself kept over;
      // none when going back to that one, to another version of the same app, or away from apps.
      leaving:
        frame === undefined
          ? undefined
          : [stack.loaded ? stack.current : stack.leaving].find(
              (before) =>
                before !== undefined && before.app.id !== frame.app.id,
            ),
    });
  }
  const leavingKey = stack.leaving?.key;
  useEffect(() => {
    if (leavingKey === undefined) return;
    const drop = setTimeout(
      () =>
        setStack((now) =>
          now.leaving?.key === leavingKey
            ? { current: now.current, loaded: now.loaded }
            : now,
        ),
      leavingMs,
    );
    return () => clearTimeout(drop);
  }, [leavingKey]);
  const frameLoaded = useCallback(
    (key: string) =>
      setStack((now) =>
        now.current?.key === key ? { current: now.current, loaded: true } : now,
      ),
    [],
  );
  const rail = {
    me,
    apps,
    open: shown?.id,
    go,
    signOut: () =>
      void api.signOut().finally(() => tellFramesSignedOut().then(onSignedOut)),
  };

  return (
    <div className="shell" data-phone={phone ? "" : undefined}>
      {!phone && <Rail {...rail} />}
      <main className="sheet">
        {home ? (
          <Home
            me={me}
            apps={apps}
            directory={directory}
            go={go}
            search={openSearch}
          />
        ) : shown === undefined ? (
          <Sheet>
            <SettingsPage
              go={go}
              search={openSearch}
              page={
                new URL(location_, "http://shell").pathname.split("/")[2] ??
                "members"
              }
              me={me}
              apps={apps}
              appsVersion={appsVersion}
              githubNotice={githubNotice}
              onSignedOut={onSignedOut}
            />
          </Sheet>
        ) : app === undefined ? (
          apps.length > 0 && (
            <Sheet>
              <div className="page-centered">
                <EmptyState
                  title={`There is no app called ${shown.id} here.`}
                  description="Pick an app from the rail."
                  headingLevel={1}
                />
              </div>
            </Sheet>
          )
        ) : (
          <>
            {[stack.leaving, frame].map(
              (each) =>
                each !== undefined && (
                  <AppFrame
                    key={each.key}
                    app={each.app}
                    appsVersion={appsVersion}
                    me={me}
                    path={each.path}
                    leaving={each !== frame}
                    holding={each === frame && stack.leaving !== undefined}
                    onLoaded={() => frameLoaded(each.key)}
                    onNavigate={navigate}
                    onSearch={openSearch}
                    onOpen={openApp}
                    onSignedOut={onSignedOut}
                  />
                ),
            )}
          </>
        )}
      </main>
      <WorkspaceSearch
        apps={apps}
        directory={directory}
        go={go}
        open={search}
        setOpen={setSearch}
      />
      {phone && <PhoneBar {...rail} />}
    </div>
  );
}

/**
 * bb box's own settings, each page reached by its sidebar link.
 * Members, Tokens and MCP clients for everyone; Apps for the owner only.
 */
function SettingsPage({
  me,
  apps,
  appsVersion,
  go,
  search,
  page,
  githubNotice,
  onSignedOut,
}: {
  me: Me;
  apps: AppInfo[];
  go: (path: string) => void;
  search: () => void;
  page: string;
  appsVersion: string | undefined;
  githubNotice: string | undefined;
  onSignedOut: () => void;
}) {
  const pages = [
    { id: "members", label: "Members", Icon: MembersIcon },
    ...(me.me.role === "owner"
      ? [{ id: "apps", label: "Apps", Icon: AppsIcon }]
      : []),
    { id: "appearance", label: "Appearance", Icon: AppearanceIcon },
    { id: "sign-in", label: "Sign-in", Icon: GithubIcon },
    { id: "tokens", label: "Tokens", Icon: KeyIcon },
    { id: "mcp-clients", label: "MCP clients", Icon: McpIcon },
  ];
  const links = pages.map(({ id, label, Icon }) => (
    <SidebarLink
      key={id}
      href={`/settings/${id}`}
      current={id === page}
      label={label}
      icon={<Icon />}
      onClick={(e) => {
        e.preventDefault();
        go(`/settings/${id}`);
      }}
    />
  ));
  return (
    <SidebarLayout
      sidebar={
        <Sidebar
          label="Settings pages"
          top={
            <>
              <SidebarLink
                label="Search"
                icon={<SearchIcon />}
                onClick={search}
                quiet
              />
              <button
                className="history"
                aria-label="Back"
                onClick={() => history.back()}
              >
                <BackIcon />
              </button>
              <button
                className="history"
                aria-label="Forward"
                onClick={() => history.forward()}
              >
                <ForwardIcon />
              </button>
            </>
          }
          foot={
            <WorkspaceFoot
              workspace={me.workspace.name}
              app="Settings"
              href="/settings/members"
              current
            />
          }
        >
          <SidebarSection>{links}</SidebarSection>
        </Sidebar>
      }
    >
      <Page title="Settings" wide={page === "apps"}>
        <select
          className="settings-mobile"
          aria-label="Settings page"
          value={page}
          onChange={(e) => go("/settings/" + e.target.value)}
        >
          {pages.map((p) => (
            <option value={p.id} key={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {page === "members" && (
          <MembersSection me={me} onSignedOut={onSignedOut} />
        )}
        {page === "apps" && me.me.role === "owner" && (
          <AppsSection
            me={me}
            rail={apps}
            appsVersion={appsVersion}
            onSignedOut={onSignedOut}
          />
        )}
        {page === "appearance" && (
          <AppearanceSection onSignedOut={onSignedOut} />
        )}
        {page === "sign-in" && (
          <SignInSection notice={githubNotice} onSignedOut={onSignedOut} />
        )}
        {page === "tokens" && (
          <TokensSection me={me} onSignedOut={onSignedOut} />
        )}
        {page === "mcp-clients" && (
          <ClientsSection me={me} onSignedOut={onSignedOut} />
        )}
        {!pages.some((p) => p.id === page) && (
          <p>This settings page is not available.</p>
        )}
      </Page>
    </SidebarLayout>
  );
}

/**
 * How bb box is drawn for the person: light, dark, or as their device is. Kept by the platform
 * (platform/src/appearance.ts), so it holds on every device they sign in from, and shown at once:
 * the shell, and every app's frame, which the shell tells.
 */
function AppearanceSection({ onSignedOut }: { onSignedOut: () => void }) {
  const appearance = useAppearance();
  const [error, setError] = useState<string | undefined>(undefined);
  const choose = async (next: Appearance) => {
    const before = appearance;
    setError(undefined);
    showAppearance(next);
    try {
      await api.setAppearance(next);
    } catch (failure) {
      showAppearance(before);
      if (failure instanceof CallFailed && failure.status === 401)
        return onSignedOut();
      setError(messageOf(failure));
    }
  };
  return (
    <Section
      title="Appearance"
      description="How bb box looks to you, its pages and every app's, on every device you sign in from."
    >
      <Group title="Theme">
        <Row
          title="Light or dark"
          description="System follows your device's setting."
          end={
            <SegmentedControl
              label="Appearance"
              size="sm"
              value={appearance}
              onChange={(value) => void choose(value as Appearance)}
            >
              <SegmentedControlItem value="light" label="Light" />
              <SegmentedControlItem value="dark" label="Dark" />
              <SegmentedControlItem value="system" label="System" />
            </SegmentedControl>
          }
        />
      </Group>
      <Refusal>{error}</Refusal>
    </Section>
  );
}

/**
 * How the person signs in: their password, and GitHub, which they connect here (to GitHub and
 * back) and disconnect while a password is left. Shown when this server offers GitHub, or when
 * one is connected.
 */
function SignInSection({
  notice,
  onSignedOut,
}: {
  /** Why connecting GitHub did not work, from the trip this page came back from. */
  notice: string | undefined;
  onSignedOut: () => void;
}) {
  const [ways, setWays] = useState<WaysIn | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(notice);
  const [leaving, setLeaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const failed = useCallback(
    (failure: unknown) => {
      if (failure instanceof CallFailed && failure.status === 401)
        return onSignedOut();
      setError(messageOf(failure));
    },
    [onSignedOut],
  );
  useEffect(() => {
    api.waysIn().then(setWays, failed);
  }, [failed]);

  if (ways === undefined) return <Refusal>{error}</Refusal>;

  const connect = async () => {
    setError(undefined);
    setLeaving(true);
    try {
      const { url } = await api.github("link");
      location.assign(url);
    } catch (failure) {
      failed(failure);
      setLeaving(false);
    }
  };

  return (
    <Section
      title="Sign-in"
      description="The ways you sign in to this workspace."
    >
      <Group title="Ways in">
        <Row
          title="Password"
          description={
            ways.password
              ? "Your email and a password."
              : "None: you sign in with GitHub."
          }
        />
        {(ways.githubOffered || ways.github) && (
          <Row
            title="GitHub"
            description={
              ways.github === null
                ? "Not connected."
                : `Connected${ways.github.login === null ? "" : ` as @${ways.github.login}`}.${ways.password ? "" : " It is your only way in, so it stays connected."}`
            }
            end={
              ways.github !== null ? (
                <Button
                  size="sm"
                  label="Disconnect"
                  isDisabled={!ways.password}
                  onClick={() => setDisconnecting(true)}
                />
              ) : (
                <Button
                  size="sm"
                  label="Connect GitHub"
                  icon={<GithubIcon />}
                  isLoading={leaving}
                  onClick={() => void connect()}
                />
              )
            }
          />
        )}
      </Group>
      <Refusal>{error}</Refusal>
      <ConfirmDialog
        open={disconnecting}
        title="Disconnect GitHub?"
        description="You will sign in with your email and password. You can connect GitHub again here."
        action="Disconnect"
        onConfirm={async () => {
          try {
            setWays({
              ...(await api.disconnectGitHub()),
              githubOffered: ways.githubOffered,
            });
          } catch (failure) {
            if (failure instanceof CallFailed && failure.status === 401)
              onSignedOut();
            throw failure;
          }
        }}
        onClose={() => setDisconnecting(false)}
      />
    </Section>
  );
}

function MembersSection({
  me,
  onSignedOut,
}: {
  me: Me;
  onSignedOut: () => void;
}) {
  const [members, setMembers] = useState<Person[]>([]);
  /** The list's version as last read: it changes with each join and each removal, and only then. */
  const [version, setVersion] = useState<string | undefined>(undefined);
  /** The invitation link made here, and whether someone has used it since. */
  const [link, setLink] = useState<
    { url: string; token: string; used: boolean } | undefined
  >(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  /** Why the list cannot be followed right now, while it cannot. */
  const [unfollowed, setUnfollowed] = useState<string | undefined>(undefined);
  /** Who the owner asked to remove, while the question is open. */
  const [removing, setRemoving] = useState<Person | undefined>(undefined);
  const isOwner = me.me.role === "owner";

  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      setError(undefined);
      try {
        await action();
      } catch (failure) {
        if (failure instanceof CallFailed && failure.status === 401)
          return onSignedOut();
        setError(messageOf(failure));
      }
    },
    [onSignedOut],
  );

  const refresh = useCallback(
    () =>
      act(async () => {
        const page = await api.members();
        setMembers(page.members);
        setVersion(page.version);
      }),
    [act],
  );

  // The list follows who joins and who is removed: each read after the first waits until the
  // list is another than the one shown.
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      let version: string | undefined;
      while (!stop.signal.aborted) {
        try {
          // Held only while the tab is shown (held.ts).
          const page =
            version === undefined
              ? await api.members(undefined, stop.signal)
              : await whileShown(stop.signal, (signal) =>
                  api.members(version, signal),
                );
          if (page === undefined) continue;
          // An idle answer (the wait ran out) is the same list: nothing to draw again.
          if (page.version !== version) {
            setMembers(page.members);
            setVersion(page.version);
          }
          setUnfollowed(undefined);
          version = page.version;
        } catch (failure) {
          if (stop.signal.aborted) return;
          if (failure instanceof CallFailed && failure.status === 401)
            return onSignedOut();
          setUnfollowed(messageOf(failure));
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      }
    })();
    return () => stop.abort();
  }, [onSignedOut]);

  // Once someone has joined, the link shown may be the one they used: it works once. Asked when
  // the link is made and each time the members change, not on each idle answer.
  useEffect(() => {
    if (link === undefined || link.used) return;
    let current = true;
    void api
      .signUpState({ kind: "invitation", token: link.token })
      .then((state) => {
        if (current && state.signUp !== "invitation")
          setLink({ ...link, used: true });
      })
      .catch(() => undefined);
    return () => void (current = false);
  }, [version, link]);

  // Drawn once the list has been read (or could not be): the people's card is not drawn empty
  // and then filled, which would push Invite down under it.
  if (version === undefined && unfollowed === undefined && error === undefined)
    return null;

  return (
    <>
      <Section
        title="People"
        description={`Everyone in ${me.workspace.name}. Removing someone ends everything they have open.`}
      >
        {(error ?? unfollowed) && (
          <Banner
            status="error"
            role="alert"
            title={error ?? unfollowed}
            collapsible={false}
          />
        )}
        <ul className="bbx-card members-list" aria-label="People" role="list">
          {members.map((person) => (
            <li key={person.id}>
              <Row
                strong
                start={<Avatar name={person.name} size="sm" tooltip={false} />}
                title={
                  <>
                    <span>{person.name}</span>{" "}
                    {person.id === me.me.id && <Mark>You</Mark>}
                  </>
                }
                description={person.email}
                end={
                  <>
                    <span className="member-role">
                      {person.role === "owner" ? "Owner" : "Member"}
                    </span>
                    {isOwner && person.role !== "owner" && (
                      <MoreMenu
                        size="sm"
                        label={`More actions for ${person.name}`}
                        items={[
                          {
                            label: "Remove",
                            onClick: () => setRemoving(person),
                          },
                        ]}
                      />
                    )}
                  </>
                }
              />
            </li>
          ))}
        </ul>
      </Section>
      {isOwner && (
        <Section
          title="Invite"
          end={
            <Button
              size="sm"
              label="Create an invitation link"
              // Not a clickAction: a busy button is named by an aria-label, which a
              // search for the invitation link's field by its label would also find.
              onClick={() =>
                act(async () => {
                  const { token, path } = await api.invite();
                  setLink({
                    url: location.origin + path,
                    token,
                    used: false,
                  });
                })
              }
            />
          }
        >
          <Card>
            <Row
              title="Invitation link"
              description="Whoever opens it can make an account here. It works once."
            />
            {link && !link.used && (
              <UnderRow>
                <CopyLine label="Invitation link" value={link.url} />
              </UnderRow>
            )}
            {link?.used && (
              <UnderRow>
                <Text as="p" type="body" color="secondary">
                  This link has been used. Create another to invite someone
                  else.
                </Text>
              </UnderRow>
            )}
          </Card>
        </Section>
      )}
      <ConfirmDialog
        open={removing !== undefined}
        title={`Remove ${removing?.name ?? "this person"}?`}
        description="They can no longer open this workspace, and every page of theirs is signed out. To have them back, invite them again."
        action="Remove"
        onConfirm={async () => {
          try {
            await api.remove(removing!.id);
          } catch (failure) {
            if (failure instanceof CallFailed && failure.status === 401)
              onSignedOut();
            throw failure;
          }
          await refresh();
        }}
        onClose={() => setRemoving(undefined)}
      />
    </>
  );
}
