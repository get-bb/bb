import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, CallFailed, type Me, type Person, type SignUp } from "./api.ts";

/** The invitation token when the page is an invitation link (`/join/<token>`). */
const invitationInPath = () => {
  const match = /^\/join\/([^/]+)$/.exec(location.pathname);
  return match ? decodeURIComponent(match[1]!) : undefined;
};

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (error) {
      if (error instanceof CallFailed && error.status === 401) setMe(null);
      else throw error;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const signedIn = useCallback(async () => {
    history.replaceState(null, "", "/");
    await load();
  }, [load]);

  if (me === undefined) return null;
  if (me === null) return <SignedOut onSignedIn={signedIn} />;
  return <Workspace me={me} onSignedOut={() => setMe(null)} />;
}

function SignedOut({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const invitation = invitationInPath();
  const [state, setState] = useState<SignUp | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    void api.signUpState(invitation).then(setState);
  }, [invitation]);

  if (state === undefined) return null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "");
    setError(undefined);
    try {
      if (state.signUp === "closed") {
        await api.signIn({ email: field("email"), password: field("password") });
      } else {
        await api.signUp(
          { name: field("name"), email: field("email"), password: field("password") },
          invitation,
        );
      }
      await onSignedIn();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
    }
  };

  const title =
    state.signUp === "first-run"
      ? "Create the owner account"
      : state.signUp === "invitation"
        ? `Join ${state.workspace}`
        : "Sign in";

  return (
    <main className="signed-out">
      <h1>{title}</h1>
      {state.signUp === "first-run" && (
        <p>You are the first person here, so you will own this workspace.</p>
      )}
      {state.signUp === "closed" && invitation !== undefined && (
        <p>This invitation link has been used or is not valid.</p>
      )}
      <form onSubmit={submit}>
        {state.signUp !== "closed" && (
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
            autoComplete={state.signUp === "closed" ? "current-password" : "new-password"}
            minLength={8}
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit">{state.signUp === "closed" ? "Sign in" : "Create account"}</button>
      </form>
    </main>
  );
}

function Workspace({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [members, setMembers] = useState<Person[]>([]);
  const [link, setLink] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const isOwner = me.me.role === "owner";

  const refresh = useCallback(async () => {
    try {
      setMembers((await api.members()).members);
    } catch (failure) {
      if (failure instanceof CallFailed && failure.status === 401) onSignedOut();
      else setError(failure instanceof Error ? failure.message : "Something went wrong.");
    }
  }, [onSignedOut]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (action: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      if (failure instanceof CallFailed && failure.status === 401) return onSignedOut();
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
    }
  };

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
          onClick={() => act(async () => (await api.signOut(), onSignedOut()))}
        >
          Sign out
        </button>
      </header>
      <main>
        <section>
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
                onClick={() =>
                  act(async () => setLink(location.origin + (await api.invite()).path))
                }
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
      </main>
    </div>
  );
}
