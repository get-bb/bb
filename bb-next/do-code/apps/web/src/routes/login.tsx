import { createFileRoute, redirect } from "@tanstack/react-router";

import {
  afterSignInPath,
  oauthErrorOf,
  withoutOAuthError,
} from "../components/docode/signInBounce";
import { useEffect, useState, type SubmitEvent } from "react";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { TextInput } from "@astryxdesign/core/TextInput";
import { OnboardingPage } from "../components/docode/OnboardingPage";
import { GitHubIcon, GoogleIcon } from "../components/Icons";
import { DoCodeMark } from "../components/DoCodeMark";
import { ACCOUNT_API_PREFIX, DO_CODE_APP_NAME } from "../doCode";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";

/**
 * Do Code's sign-in page, where a signed-out browser is sent: the credential is Better Auth's
 * session cookie.
 */
export const Route = createFileRoute("/login")({
  beforeLoad: ({ context }) => {
    const { status } = context.authGateState;
    if (status === "authenticated") {
      // do-code: a link that needed a sign-in (an invitation, a computer to pair) is opened
      // now; `next` is only ever a path of this app.
      throw redirect({ href: afterSignInPath(window.location.search), replace: true });
    }
  },
  component: LoginRouteView,
});

type Mode = "sign-in" | "sign-up";

type AccountResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

function readErrorMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { message } = body as { readonly message?: unknown };
  return typeof message === "string" && message.trim().length > 0 ? message : null;
}

/** Posts to one of Better Auth's routes. The session cookie comes back on the response. */
async function postAccount(path: string, payload: Record<string, string>): Promise<AccountResult> {
  let response: Response;
  try {
    // The same server that answers `/api/auth/session` for the auth gate.
    response = await fetch(resolvePrimaryEnvironmentHttpUrl(`${ACCOUNT_API_PREFIX}${path}`), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: "Could not reach the server. Check your connection and retry." };
  }

  if (response.ok) {
    return { ok: true };
  }

  const body: unknown = await response.json().catch(() => null);
  return {
    ok: false,
    message: readErrorMessage(body) ?? `The server refused the request (${response.status}).`,
  };
}

/** The sign-in methods the deployment offers beyond a password: `/api/auth-methods`. */
type AuthMethods = { readonly github: boolean; readonly google: boolean };

async function fetchAuthMethods(): Promise<AuthMethods> {
  try {
    const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/auth-methods"), {
      credentials: "include",
    });
    if (!response.ok) return { github: false, google: false };
    const body = (await response.json()) as Partial<AuthMethods>;
    return { github: body.github === true, google: body.google === true };
  } catch {
    return { github: false, google: false };
  }
}

/** Where someone who has just made their account goes: the first run, then where they were headed. */
export function firstRunPath(search: string): string {
  const next = afterSignInPath(search);
  return next === "/" ? "/welcome" : `/welcome?next=${encodeURIComponent(next)}`;
}

type SocialProvider = "github" | "google";

/**
 * Start signing in with GitHub or Google: Better Auth answers with the provider's address, and
 * the provider sends the browser back to its callback, which sets the session cookie and comes
 * on to `next`, or to the first run for an account it has just made.
 */
async function startSocialSignIn(
  provider: SocialProvider,
  search: string,
): Promise<AccountResult & { url?: string }> {
  const origin = window.location.origin;
  const rest = withoutOAuthError(search);
  let response: Response;
  try {
    response = await fetch(
      resolvePrimaryEnvironmentHttpUrl(`${ACCOUNT_API_PREFIX}/sign-in/social`),
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider,
          callbackURL: `${origin}${afterSignInPath(rest)}`,
          errorCallbackURL: `${origin}/login${rest}`,
          newUserCallbackURL: `${origin}${firstRunPath(rest)}`,
        }),
      },
    );
  } catch {
    return { ok: false, message: "Could not reach the server. Check your connection and retry." };
  }
  const body: unknown = await response.json().catch(() => null);
  const url = (body as { url?: unknown } | null)?.url;
  if (response.ok && typeof url === "string") return { ok: true, url };
  return {
    ok: false,
    message: readErrorMessage(body) ?? `The server refused the request (${response.status}).`,
  };
}

function LoginRouteView() {
  const [mode, setMode] = useState<Mode>("sign-in");
  // A sign-in that came back refused ("not linked yet: sign in with your password") opens the form.
  const [withEmail, setWithEmail] = useState(() => oauthErrorOf(window.location.search) !== null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState(
    () => oauthErrorOf(window.location.search) ?? "",
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [methods, setMethods] = useState<AuthMethods | null>(null);
  const isSignUp = mode === "sign-up";
  const social = methods !== null && (methods.github || methods.google);
  // Without GitHub or Google there is only the form, so it is open from the start.
  const formOpen = withEmail || (methods !== null && !social);

  useEffect(() => {
    let live = true;
    void fetchAuthMethods().then((found) => {
      if (live) setMethods(found);
    });
    // What a failed sign-in added to the address is shown once, not kept in it.
    const rest = withoutOAuthError(window.location.search);
    if (rest !== window.location.search) {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest}`);
    }
    return () => {
      live = false;
    };
  }, []);

  const handleSocial = async (provider: SocialProvider) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage("");
    const result = await startSocialSignIn(provider, window.location.search);
    if (!result.ok || result.url === undefined) {
      setErrorMessage(result.ok ? "The server gave no address to sign in at." : result.message);
      setIsSubmitting(false);
      return;
    }
    // The provider's own page, in this tab: it comes back here signed in.
    window.location.assign(result.url);
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setErrorMessage("");
    const result = isSignUp
      ? await postAccount("/sign-up/email", { name: name.trim(), email: email.trim(), password })
      : await postAccount("/sign-in/email", { email: email.trim(), password });

    if (!result.ok) {
      setErrorMessage(result.message);
      setIsSubmitting(false);
      return;
    }

    // A full load, not a navigation: the auth gate keeps its answer for the page's lifetime.
    // The form stays disabled while the page is replaced. A new account starts with the first run.
    window.location.assign(
      isSignUp ? firstRunPath(window.location.search) : afterSignInPath(window.location.search),
    );
  };

  return (
    <OnboardingPage className="flex flex-col items-stretch">
      <DoCodeMark aria-hidden className="mx-auto mt-1 size-11 text-foreground" />
      <Heading level={1} justify="center" className="mt-4">
        {DO_CODE_APP_NAME}
      </Heading>

      {methods?.github || methods?.google ? (
        <div className="mt-6 flex flex-col gap-2">
          {methods?.github ? (
            <Button
              label="Continue with GitHub"
              width="100%"
              size="lg"
              variant="primary"
              icon={<GitHubIcon aria-hidden className="size-4" />}
              isDisabled={isSubmitting}
              onClick={() => void handleSocial("github")}
            />
          ) : null}
          {methods?.google ? (
            <Button
              label="Continue with Google"
              width="100%"
              size="lg"
              variant={methods.github ? "secondary" : "primary"}
              icon={<GoogleIcon aria-hidden className="size-4" />}
              isDisabled={isSubmitting}
              onClick={() => void handleSocial("google")}
            />
          ) : null}
        </div>
      ) : null}

      {formOpen ? (
        <form
          className={`flex flex-col gap-2 ${social ? "mt-4" : "mt-6"}`}
          onSubmit={(event) => void handleSubmit(event)}
        >
          {isSignUp ? (
            <TextInput
              label="Name"
              isLabelHidden
              placeholder="Name"
              htmlName="name"
              autoComplete="name"
              isDisabled={isSubmitting}
              isRequired
              value={name}
              onChange={setName}
            />
          ) : null}
          <TextInput
            label="Email"
            isLabelHidden
            placeholder="Email"
            htmlName="email"
            type="email"
            autoCapitalize="none"
            autoComplete="email"
            hasAutoCorrect={false}
            hasSpellCheck={false}
            hasAutoFocus={social === true}
            isDisabled={isSubmitting}
            isRequired
            value={email}
            onChange={setEmail}
          />
          <TextInput
            label="Password"
            isLabelHidden
            placeholder="Password"
            htmlName="password"
            type="password"
            autoComplete={isSignUp ? "new-password" : "current-password"}
            isDisabled={isSubmitting}
            isRequired
            value={password}
            onChange={setPassword}
          />
          <Button
            label={isSignUp ? "Create account" : "Sign in"}
            type="submit"
            width="100%"
            variant={social ? "secondary" : "primary"}
            isLoading={isSubmitting}
          />
        </form>
      ) : null}

      {errorMessage ? (
        <Banner className="mt-4" status="error" role="alert" title={errorMessage} />
      ) : null}

      <div className="mt-3 flex justify-center gap-2">
        {social && !formOpen ? (
          <Button label="Use email" variant="ghost" size="sm" onClick={() => setWithEmail(true)} />
        ) : null}
        {formOpen ? (
          <Button
            label={isSignUp ? "I have an account" : "Create an account"}
            variant="ghost"
            size="sm"
            isDisabled={isSubmitting}
            onClick={() => {
              setMode(isSignUp ? "sign-in" : "sign-up");
              setErrorMessage("");
            }}
          />
        ) : null}
      </div>
    </OnboardingPage>
  );
}
