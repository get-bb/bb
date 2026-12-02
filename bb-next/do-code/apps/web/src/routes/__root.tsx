import {
  Outlet,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { Check, Copy } from "~/lib/iconNodes";
import { useEffect } from "react";

// do-code: the title no longer needs APP_BASE_NAME, APP_STAGE_LABEL or branding.logic.
import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { DO_CODE_APP_NAME } from "../doCode";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPalette";
import { CustomSnoozeDialogHost } from "../components/CustomSnoozeDialog";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { FirstRunGate } from "../components/onboarding/FirstRunGate";
import { HiddenPause } from "../components/docode/HiddenPause"; // do-code
import { ThreadNotificationCoordinator } from "../components/ThreadNotificationCoordinator";
import { ChannelNotices } from "../components/channels/ChannelNotices";
import { PushNotificationCoordinator } from "../components/docode/PushNotifications"; // do-code
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { ThemeEditorHost } from "../components/settings/ThemeEditorHost";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "@astryxdesign/core/Button";
import { RouterAnchor } from "../components/shell/RouterAnchor";
import { MorphIcon } from "~/components/MorphIcon";
import { StandalonePage, StandalonePageHeader } from "~/components/common/StandalonePage";
import { ToastHost } from "../toasts";
import { cn } from "../lib/utils";
import { applyAppearanceFontVariables } from "~/appearanceFonts";
import { applyAppearanceContrast } from "~/appearanceContrast";
import { useClientSettings } from "../hooks/useSettings";
import { syncBrowserChromeTheme } from "../hooks/useTheme";
import { resolveInitialServerAuthGateState } from "../environments/primary";

export const Route = createRootRoute({
  beforeLoad: async () => ({ authGateState: await resolveInitialServerAuthGateState() }),
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    // do-code: the product's name.
    meta: [{ name: "title", content: DO_CODE_APP_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">Page not found</h1>
        <p className="text-sm text-muted-foreground">
          This link doesn't point to a page in {APP_DISPLAY_NAME}. Go home to start a thread.
        </p>
        <Button label="Go home" variant="primary" href="/" as={RouterAnchor} />
      </div>
    </main>
  );
}

function RootRouteView() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();

  // do-code: the sign-in page, the first run, a computer's pairing, an invitation and an
  // agent's sign-in are drawn with no app shell, as is every page for a browser that is not
  // signed in.
  if (
    pathname === "/login" ||
    pathname === "/welcome" ||
    pathname === "/pair" ||
    pathname.startsWith("/invite/") ||
    pathname === "/connect-agent" ||
    authGateState.status !== "authenticated"
  ) {
    return (
      <>
        <DocumentTitleSync />
        <BrowserChromeThemeSync key={pathname} />
        <Outlet />
      </>
    );
  }

  return (
    <ToastHost>
      <DocumentTitleSync />
      <BrowserChromeThemeSync key={pathname} />
      <ContrastAppearanceSync />
      <EnvironmentThemeSync />
      <FontAppearanceSync />
      <FirstRunGate>
        <ThreadNotificationCoordinator />
        {/* do-code: a mention, or a direct message, while not looking at its place. */}
        <ChannelNotices />
        {/* do-code: a page hidden for a while lets go of its connection (HiddenPause.tsx). */}
        <HiddenPause />
        {/* do-code: this browser's push subscription, and a tap on a notification. */}
        <PushNotificationCoordinator />
        <ReopenClosedViewShortcut />
        <ConfirmDialogHost />
        <CustomSnoozeDialogHost />
        <CommandPalette>
          <AppSidebarLayout>
            <Outlet />
          </AppSidebarLayout>
        </CommandPalette>
        {/* Above the router: a theme draft is judged by walking the app, so the
              editor has to survive navigation away from settings. */}
        <ThemeEditorHost />
      </FirstRunGate>
    </ToastHost>
  );
}

function EnvironmentThemeSync() {
  // Ordered after the palette sync so a first-run client adopting the
  // environment's own theme finds it already in the library.
  return null;
}

function ContrastAppearanceSync() {
  const appearanceContrast = useClientSettings((settings) => settings.appearanceContrast);
  const diffColorScheme = useClientSettings((settings) => settings.diffColorScheme);

  useEffect(() => {
    document.documentElement.dataset.diffColorScheme = diffColorScheme;
  }, [diffColorScheme]);

  const chatWidth = useClientSettings((settings) => settings.chatWidth);
  useEffect(() => {
    document.documentElement.dataset.chatWidth = chatWidth;
  }, [chatWidth]);

  useEffect(() => {
    applyAppearanceContrast(document.documentElement, appearanceContrast);
  }, [appearanceContrast]);

  return null;
}

function FontAppearanceSync() {
  const fontFamilySans = useClientSettings((settings) => settings.fontFamilySans);
  const fontFamilyCode = useClientSettings((settings) => settings.fontFamilyCode);
  const fontFamilyComposer = useClientSettings((settings) => settings.fontFamilyComposer);
  const fontSizeInterface = useClientSettings((settings) => settings.fontSizeInterface);
  const fontSizePrompt = useClientSettings((settings) => settings.fontSizePrompt);
  const fontSizeCode = useClientSettings((settings) => settings.fontSizeCode);
  const fontSmoothing = useClientSettings((settings) => settings.fontSmoothing);

  useEffect(() => {
    applyAppearanceFontVariables(document.documentElement, {
      sans: fontFamilySans,
      code: fontFamilyCode,
      composer: fontFamilyComposer,
      sizeInterface: fontSizeInterface,
      sizePrompt: fontSizePrompt,
      sizeCode: fontSizeCode,
      smoothing: fontSmoothing,
    });
  }, [
    fontFamilyCode,
    fontFamilyComposer,
    fontFamilySans,
    fontSizeCode,
    fontSizeInterface,
    fontSizePrompt,
    fontSmoothing,
  ]);

  return null;
}

/** Keyed by pathname: each route paints its own surface, which the browser chrome samples. */
function BrowserChromeThemeSync() {
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      syncBrowserChromeTheme();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}

function DocumentTitleSync() {
  // do-code: the tab is titled with the product's name alone.
  const title = DO_CODE_APP_NAME;

  useEffect(() => {
    document.title = title;
  }, [title]);

  return null;
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  const router = useRouter();
  const message = errorMessage(error);
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);

  return (
    <StandalonePage tone="error">
      <StandalonePageHeader
        eyebrow={APP_DISPLAY_NAME}
        title="Something went wrong."
        description={message}
      />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          label="Try again"
          variant="primary"
          size="sm"
          onClick={() => void router.invalidate()}
        />
        <Button
          label="Reload app"
          variant="secondary"
          size="sm"
          onClick={() => window.location.reload()}
        />
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">Error report</p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "error-report" });

  return (
    <Button
      label={isCopied ? "Copied" : "Copy error"}
      variant="secondary"
      size="sm"
      icon={
        <MorphIcon
          className={cn("size-4", isCopied && "text-success")}
          icon={isCopied ? Check : Copy}
        />
      }
      onClick={() => copyToClipboard(report)}
    />
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return "An unexpected router error occurred.";
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

/**
 * Takes the pathname only so tokens in the query never land on the clipboard.
 */
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}
