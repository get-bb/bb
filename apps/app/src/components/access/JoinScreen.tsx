import type { InvitePreview } from "@bb/sdk/browser";
import { PERSON_NAME_MAX_LENGTH } from "@bb/server-contract";
import { Button, buttonVariants } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";

const ROLE_DETAIL: Record<InvitePreview["role"], string> = {
  viewer: "You can read it.",
  editor: "You can read it and work in it with its agents.",
  admin: "You can do everything there, and share it with others.",
};

function placeName({ level, title }: InvitePreview["place"]): string {
  switch (level) {
    case "server":
      return "this whole bb";
    case "project":
      return `the project ${title}`;
    case "thread":
      return `the thread “${title}”`;
  }
}

function errorText(error: unknown): string {
  const httpError = asHttpError(error);
  if (httpError === null) return "Could not reach this bb. Try again.";
  return getHttpErrorMessage(httpError) ?? "That did not work. Try again.";
}

function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-border bg-card p-5">
        <h1 className="text-base font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

function OpenBbLink() {
  return (
    <a href="/" className={buttonVariants({ variant: "outline", size: "sm" })}>
      Open bb
    </a>
  );
}

function JoinForm({
  preview,
  token,
}: {
  preview: InvitePreview;
  token: string;
}) {
  const [name, setName] = useState(preview.accountName ?? "");
  const { invitedBy, place, role, signedInAs } = preview;
  const isNew = signedInAs === null;
  const join = useMutation({
    mutationFn: () =>
      sdk.experimental_people.join({
        token,
        ...(isNew ? { name: name.trim() } : {}),
      }),
    meta: { showErrorToast: false },
    onSuccess: ({ place: joined }) =>
      window.location.replace(
        joined.level === "thread"
          ? `/threads/${encodeURIComponent(joined.id)}`
          : "/",
      ),
  });
  const ready = !isNew || name.trim().length > 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) join.mutate();
  };
  return (
    <Page title={`${invitedBy} invites you to ${placeName(place)}`}>
      <p className="text-sm text-subtle-foreground">{ROLE_DETAIL[role]}</p>
      <form onSubmit={submit} className="space-y-4">
        {isNew ? (
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Your name</span>
            <Input
              autoFocus
              autoComplete="name"
              maxLength={PERSON_NAME_MAX_LENGTH}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <span className="block text-xs text-subtle-foreground">
              Everyone who uses this bb sees it.
            </span>
          </label>
        ) : (
          <p className="text-sm">You are signed in as {signedInAs.name}.</p>
        )}
        {join.isError && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(join.error)}
          </p>
        )}
        <Button
          type="submit"
          className="w-full"
          disabled={!ready || join.isPending}
        >
          {join.isPending ? "Joining…" : "Join"}
        </Button>
      </form>
    </Page>
  );
}

/** The gate of bb connect keeps the token here while someone signs in. */
const KEPT_INVITE_KEY = "bb.join-invite";

function readInviteToken(): string {
  const token = window.location.hash.replace(/^#/u, "");
  if (token.length > 0) return token;
  try {
    return window.sessionStorage.getItem(KEPT_INVITE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The page of an invite link: `/join#<token>`. */
export function JoinScreen() {
  const [token] = useState(readInviteToken);
  useEffect(() => {
    if (window.location.hash.length > 0)
      window.history.replaceState(null, "", window.location.pathname);
    try {
      window.sessionStorage.removeItem(KEPT_INVITE_KEY);
    } catch {}
  }, []);
  const preview = useQuery({
    queryKey: ["join-invite", token],
    queryFn: () => sdk.experimental_people.previewInvite({ token }),
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (token.length === 0)
    return (
      <Page title="This invite link is not complete">
        <p className="text-sm text-subtle-foreground">
          Open the link you were sent again, or ask for a new one.
        </p>
        <OpenBbLink />
      </Page>
    );
  if (preview.isError)
    return (
      <Page title="This invite can't be used">
        <p role="alert" className="text-sm text-subtle-foreground">
          {errorText(preview.error)}
        </p>
        <OpenBbLink />
      </Page>
    );
  if (preview.data === undefined) return <Page title="Opening the invite…" />;
  return <JoinForm preview={preview.data} token={token} />;
}
