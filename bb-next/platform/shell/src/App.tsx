import { useCallback, useEffect, useState, type FormEvent } from "react";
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
 * app's is `/<path>?<query>#<fragment>`), or undefined for the members page.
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

  if (failure !== undefined) return <p className="page-error">{failure}</p>;
  if (me === undefined) return null;
  if (me === null) return <SignedOut onSignedIn={signedIn} />;
  return <Workspace me={me} onSignedOut={() => setMe(null)} />;
}

function SignedOut({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [link] = useState(linkInPath);
  const [notice] = useState(signedOutNotice);
  useEffect(clearSignedOutNotice, []);
  const [state, setState] = useState<SignUp | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    api.signUpState(link).then(setState, (failure) => setError(messageOf(failure)));
  }, [link]);

  if (state === undefined)
    return error === undefined ? null : <p className="page-error">{error}</p>;

  const signingUp = state.signUp === "setup" || state.signUp === "invitation";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "");
    setError(undefined);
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
    }
  };

  if (state.signUp === "needs-setup") {
    return (
      <main className="signed-out">
        <h1>Set up this workspace</h1>
        <p>
          Open the setup address printed where the platform was started. It makes the owner's
          account.
        </p>
      </main>
    );
  }

  const title =
    state.signUp === "setup"
      ? "Create the owner account"
      : state.signUp === "invitation"
        ? `Join ${state.workspace}`
        : "Sign in";

  return (
    <main className="signed-out">
      <h1>{title}</h1>
      {notice !== undefined && <p role="status">{notice}</p>}
      {state.signUp === "setup" && <p>You will own this workspace.</p>}
      {state.signUp === "closed" && link?.kind === "invitation" && (
        <p>This invitation link has been used or is not valid.</p>
      )}
      <form onSubmit={submit}>
        {signingUp && (
          <label>
            Name
            <input name="name" autoComplete="name" required />
          </label>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={signingUp ? "new-password" : "current-password"}
            minLength={8}
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit">{signingUp ? "Create account" : "Sign in"}</button>
      </form>
    </main>
  );
}

function Workspace({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [location_, setLocation] = useState(here);

  useEffect(() => {
    api.apps().then(
      ({ apps }) => setApps(apps),
      () => setApps([]),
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

  return (
    <div className="shell">
      <header>
        <strong>{me.workspace.name}</strong>
        <span className="who">
          {me.me.name} ({me.me.role})
        </span>
        <button
          type="button"
          className="quiet"
          onClick={() => void api.signOut().finally(() => tellFramesSignedOut().then(onSignedOut))}
        >
          Sign out
        </button>
      </header>
      <nav className="rail" aria-label="Apps">
        {apps.map((candidate) => (
          <a
            key={candidate.id}
            href={`/a/${candidate.id}/`}
            aria-current={shown?.id === candidate.id ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              go(`/a/${candidate.id}/`);
            }}
          >
            {candidate.name}
          </a>
        ))}
        <a
          href="/"
          aria-current={shown === undefined ? "page" : undefined}
          onClick={(event) => {
            event.preventDefault();
            go("/");
          }}
        >
          Members
        </a>
      </nav>
      <main>
        {shown === undefined ? (
          <MembersPage me={me} onSignedOut={onSignedOut} />
        ) : app === undefined ? (
          apps.length > 0 && <p>There is no app called {shown.id} here.</p>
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
    </div>
  );
}

function MembersPage({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [members, setMembers] = useState<Person[]>([]);
  const [link, setLink] = useState<string | undefined>(undefined);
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
    <section className="members-page">
      <h2>Members</h2>
      <ul className="members">
        {members.map((person) => (
          <li key={person.id}>
            <span>
              {person.name} <span className="muted">{person.email}</span>
            </span>
            <span className="muted">{person.role}</span>
            {isOwner && person.role !== "owner" && (
              <button
                type="button"
                className="quiet"
                aria-label={`Remove ${person.name}`}
                onClick={() => act(async () => (await api.remove(person.id), await refresh()))}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {isOwner && (
        <div className="invite">
          <button
            type="button"
            onClick={() => act(async () => setLink(location.origin + (await api.invite()).path))}
          >
            Create an invitation link
          </button>
          {link && (
            <p>
              <input aria-label="Invitation link" readOnly value={link} />
              <button
                type="button"
                className="quiet"
                onClick={() => void navigator.clipboard?.writeText(link)}
              >
                Copy
              </button>
              <span className="muted">Works once.</span>
            </p>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
