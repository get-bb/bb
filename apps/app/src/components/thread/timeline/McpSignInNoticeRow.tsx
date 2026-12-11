import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import type { TimelineTitle } from "@bb/thread-view";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { appToast } from "@/components/ui/app-toast";
import { useClipboardCopy } from "@/lib/clipboard";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { sdk } from "@/lib/sdk";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import {
  TimelineLeadingIcon,
  TimelineStaticRowHeader,
  type TimelineRowHorizontalPadding,
} from "./TimelineRowHeader.js";
import {
  TimelineTitleView,
  type TimelineTitleActionResolver,
} from "./TimelineTitleView.js";

export const MCP_SIGN_IN_POLL_INTERVAL_MS = 2_000;
export const MCP_SIGN_IN_WAIT_TIMEOUT_MS = 5 * 60_000;

type SignInState =
  | { phase: "starting" }
  | { phase: "ready"; url: string }
  | { phase: "finishing"; url: string }
  | { phase: "failed"; url: string | null; message: string }
  | { phase: "expired"; message: string };

interface McpSignInNoticeRowProps {
  className: string | undefined;
  detail: string | null;
  horizontalPadding: TimelineRowHorizontalPadding;
  leadingIconStyle: CSSProperties | undefined;
  onTitleAction: TimelineTitleActionResolver | undefined;
  scope: string | null;
  server: string;
  threadId: string;
  title: TimelineTitle;
}

export function McpSignInNoticeRow({
  className,
  detail,
  horizontalPadding,
  leadingIconStyle,
  onTitleAction,
  scope,
  server,
  threadId,
  title,
}: McpSignInNoticeRowProps) {
  const formId = useId();
  const [signInState, setSignInState] = useState<SignInState | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const attemptRef = useRef(0);
  const deadlineRef = useRef(0);
  const registration =
    scope === null ? server : `${server} (environment ${scope})`;
  const authorizationUrl =
    signInState !== null &&
    signInState.phase !== "starting" &&
    signInState.phase !== "expired"
      ? signInState.url
      : null;
  const { copied, copy } = useClipboardCopy({
    text: authorizationUrl ?? "",
    successMessage: "Sign-in link copied",
  });

  const close = () => {
    attemptRef.current += 1;
    setSignInState(null);
    setCallbackUrl("");
  };

  const succeed = () => {
    attemptRef.current += 1;
    setSignedIn(true);
    setSignInState(null);
    setCallbackUrl("");
    appToast.success(`Signed in to ${registration}`);
  };

  const start = async () => {
    const attempt = ++attemptRef.current;
    setSignInState({ phase: "starting" });
    setCallbackUrl("");
    try {
      const result = await sdk.threads.experimental_mcpSignIn.start({
        threadId,
        server,
        scope,
      });
      if (attempt !== attemptRef.current) return;
      if (result.authorizationUrl === null) {
        succeed();
        return;
      }
      deadlineRef.current = Date.now() + MCP_SIGN_IN_WAIT_TIMEOUT_MS;
      setSignInState({ phase: "ready", url: result.authorizationUrl });
    } catch (error) {
      if (attempt !== attemptRef.current) return;
      setSignInState({
        phase: "failed",
        url: null,
        message: getMutationErrorMessage({
          error,
          fallbackMessage: `Couldn't start the sign-in to ${registration}.`,
        }),
      });
    }
  };

  const finish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const pasted = callbackUrl.trim();
    if (pasted.length === 0 || authorizationUrl === null) return;
    if (signInState?.phase === "finishing") return;
    const attempt = attemptRef.current;
    setSignInState({ phase: "finishing", url: authorizationUrl });
    try {
      const result = await sdk.threads.experimental_mcpSignIn.complete({
        threadId,
        server,
        scope,
        callbackUrl: pasted,
      });
      if (attempt !== attemptRef.current) return;
      if (result.signedIn) {
        succeed();
        return;
      }
      setSignInState({ phase: "ready", url: authorizationUrl });
    } catch (error) {
      if (attempt !== attemptRef.current) return;
      setSignInState({
        phase: "failed",
        url: authorizationUrl,
        message: getMutationErrorMessage({
          error,
          fallbackMessage: `Couldn't finish the sign-in to ${registration}.`,
        }),
      });
    }
  };

  const onPolledSignIn = useEffectEvent(succeed);
  const onPollStopped = useEffectEvent((error: unknown | null) => {
    setSignInState({
      phase: "expired",
      message:
        error === null
          ? `The sign-in to ${registration} didn't finish. Restart sign-in to try again.`
          : getMutationErrorMessage({
              error,
              fallbackMessage: `Couldn't check the sign-in to ${registration}.`,
            }),
    });
  });
  const polling = signInState?.phase === "ready";
  useEffect(() => {
    if (!polling) return;
    const attempt = attemptRef.current;
    const controller = new AbortController();
    const stopped = () =>
      controller.signal.aborted || attempt !== attemptRef.current;
    const pause = () =>
      new Promise<void>((resolve) => {
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          controller.signal.removeEventListener("abort", onAbort);
          resolve();
        }, MCP_SIGN_IN_POLL_INTERVAL_MS);
        controller.signal.addEventListener("abort", onAbort, { once: true });
      });
    const poll = async () => {
      while (!stopped()) {
        await pause();
        if (stopped()) return;
        const pastDeadline = Date.now() > deadlineRef.current;
        const result = await sdk.threads.experimental_mcpSignIn
          .complete({ threadId, server, scope })
          .then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        if (stopped()) return;
        if (!result.ok) {
          onPollStopped(result.error);
          return;
        }
        if (result.value.signedIn) {
          onPolledSignIn();
          return;
        }
        if (pastDeadline) {
          onPollStopped(null);
          return;
        }
      }
    };
    void poll();
    return () => controller.abort();
  }, [polling, scope, server, threadId]);

  const busy =
    signInState?.phase === "starting" || signInState?.phase === "finishing";
  const startFailed =
    signInState?.phase === "failed" && authorizationUrl === null;
  const restartMessage =
    signInState?.phase === "expired" || startFailed
      ? signInState.message
      : null;

  return (
    <>
      <TimelineStaticRowHeader
        horizontalPadding={horizontalPadding}
        className={className}
      >
        <span
          className="inline-flex min-w-0 max-w-full items-center gap-1.5"
          data-mcp-sign-in-server={server}
          data-mcp-sign-in-state={signedIn ? "signed-in" : "required"}
        >
          <TimelineLeadingIcon
            icon="AlertTriangle"
            iconUrl={undefined}
            style={leadingIconStyle}
          />
          <TimelineTitleView title={title} onTitleAction={onTitleAction} />
          {scope !== null ? (
            <span
              className="max-w-2/5 shrink-0 truncate text-sm text-muted-foreground"
              title={`Environment ${scope}`}
            >
              {scope}
            </span>
          ) : null}
          {signedIn ? (
            <span className="shrink-0 text-sm font-medium text-success-foreground">
              Signed in
            </span>
          ) : (
            <button
              type="button"
              disabled={signInState !== null}
              aria-label={`Sign in to ${registration}`}
              onClick={() => void start()}
              className="shrink-0 cursor-pointer rounded-sm text-sm font-medium text-timeline-accent underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none pointer-coarse:-my-3 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:px-1.5"
            >
              Sign in
            </button>
          )}
        </span>
      </TimelineStaticRowHeader>

      <Dialog
        open={signInState !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle
              className="truncate pr-8"
              title={`Sign in to ${registration}`}
            >
              Sign in to {registration}
            </DialogTitle>
            <DialogDescription>
              Approve access in your browser. If it runs on the machine running
              this thread, sign-in finishes on its own.
            </DialogDescription>
          </DialogHeader>

          <div className="grid min-h-40 content-start gap-3 wrap-anywhere">
            {signInState?.phase === "starting" ? (
              <p className="text-sm text-muted-foreground" role="status">
                Starting sign-in…
              </p>
            ) : null}

            {restartMessage !== null ? (
              <div className="grid gap-2">
                <p role="alert" className="text-sm text-destructive-text">
                  {restartMessage}
                </p>
                {detail !== null ? (
                  <p className="text-sm text-muted-foreground">{detail}</p>
                ) : null}
              </div>
            ) : null}

            {authorizationUrl !== null ? (
              <form
                id={formId}
                className="grid content-start gap-3"
                onSubmit={(event) => void finish(event)}
              >
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openUrlInExternalBrowser(authorizationUrl)}
                  >
                    <Icon
                      name="ArrowUpRight"
                      className="size-3.5"
                      aria-hidden
                    />
                    Open sign-in page
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void copy()}
                  >
                    <Icon
                      name={copied ? "Check" : "Copy"}
                      className="size-3.5"
                      aria-hidden
                    />
                    Copy link
                  </Button>
                </div>
                <label className="grid gap-1.5 text-sm text-muted-foreground">
                  <span>
                    On another device, the browser ends on a page that may not
                    load. Paste that page&apos;s address here.
                  </span>
                  <Input
                    type="text"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="http://localhost:…/callback?code=…"
                    value={callbackUrl}
                    maxLength={16_384}
                    disabled={signInState?.phase === "finishing"}
                    onChange={(event) => setCallbackUrl(event.target.value)}
                  />
                </label>
                {signInState?.phase === "failed" ? (
                  <p role="alert" className="text-sm text-destructive-text">
                    {signInState.message}
                  </p>
                ) : null}
              </form>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            {restartMessage !== null ? (
              <Button type="button" onClick={() => void start()}>
                {startFailed ? "Try again" : "Restart sign-in"}
              </Button>
            ) : (
              <Button
                type="submit"
                form={formId}
                disabled={
                  busy ||
                  authorizationUrl === null ||
                  callbackUrl.trim().length === 0
                }
              >
                {signInState?.phase === "finishing"
                  ? "Finishing sign-in…"
                  : "Finish sign-in"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
