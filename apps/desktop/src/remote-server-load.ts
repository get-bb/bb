import type { StartupAction } from "./local-view.js";

const ELECTRON_LOAD_ERROR_CODE = /\bERR_[A-Z_]+ \(-?\d+\)/u;

export const REMOTE_SERVER_RESPONSE_TIMEOUT_MS = 30_000;

interface RemoteServerStartupError {
  actions: StartupAction[];
  details: string;
  logs: string;
  title: string;
}

export interface LoadRemoteServerPageArgs {
  isCurrent(): boolean;
  loadStartupError(args: RemoteServerStartupError): Promise<void>;
  loadUrl(args: {
    responseTimeoutMs: number | null;
    url: string;
  }): Promise<void>;
  logWarning(message: string): void;
  serverUrl: string;
}

function describeServerUrl(serverUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    return "the saved bb server";
  }
  return `the bb server at ${parsed.origin}`;
}

function formatLoadFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return ELECTRON_LOAD_ERROR_CODE.exec(message)?.[0] ?? "the page load failed";
}

export async function loadRemoteServerPage(
  args: LoadRemoteServerPageArgs,
): Promise<boolean> {
  try {
    await args.loadUrl({
      responseTimeoutMs: REMOTE_SERVER_RESPONSE_TIMEOUT_MS,
      url: args.serverUrl,
    });
    return true;
  } catch (error) {
    if (!args.isCurrent()) {
      return false;
    }
    const label = describeServerUrl(args.serverUrl);
    args.logWarning(
      `[desktop] could not load ${label}: ${formatLoadFailure(error)}`,
    );
    await args.loadStartupError({
      actions: [
        { id: "retry", label: "Try again" },
        { id: "choose-server", label: "Choose server…" },
      ],
      details:
        `${label.charAt(0).toUpperCase()}${label.slice(1)} did not answer. ` +
        "Check that the machine is awake and reachable.",
      logs: "",
      title: "Could not reach this bb server",
    });
    return false;
  }
}
