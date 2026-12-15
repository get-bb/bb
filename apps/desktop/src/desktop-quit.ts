import { appSettingsSchema } from "@bb/domain";
import {
  desktopQuitStatusSchema,
  type DesktopQuitStatus,
} from "@bb/server-contract";
import { z } from "zod";

const QUIT_REQUEST_TIMEOUT_MS = 3000;

const generalSettingsConfigSchema = z.object({
  generalSettings: appSettingsSchema.strip(),
});

interface LocalServerRequestArgs {
  fetchImpl: typeof fetch;
  serverUrl: string;
}

interface QuitEvent {
  preventDefault(): void;
}

interface DesktopQuitDependencies {
  readStatus(): Promise<DesktopQuitStatus>;
  confirm(runningAgentCount: number | null): Promise<{
    quit: boolean;
    dontAskAgain: boolean;
  }>;
  disableConfirmation(): Promise<void>;
  finishQuit(): Promise<void>;
  quitApplication(): void;
  requestQuit(): void;
  onError(error: unknown): void;
}

export async function readDesktopQuitStatus(
  args: LocalServerRequestArgs,
): Promise<DesktopQuitStatus> {
  const response = await args.fetchImpl(
    new URL("/api/v1/system/quit-status", args.serverUrl),
    { signal: AbortSignal.timeout(QUIT_REQUEST_TIMEOUT_MS) },
  );
  if (!response.ok) {
    throw new Error(`Quit status request failed: ${response.status}`);
  }
  return desktopQuitStatusSchema.parse(await response.json());
}

export async function disableDesktopQuitConfirmation(
  args: LocalServerRequestArgs,
): Promise<void> {
  const configResponse = await args.fetchImpl(
    new URL("/api/v1/system/config", args.serverUrl),
    { signal: AbortSignal.timeout(QUIT_REQUEST_TIMEOUT_MS) },
  );
  if (!configResponse.ok) {
    throw new Error(
      `Could not read general settings: ${configResponse.status}`,
    );
  }
  const { generalSettings } = generalSettingsConfigSchema.parse(
    await configResponse.json(),
  );
  const response = await args.fetchImpl(
    new URL("/api/v1/settings/general", args.serverUrl),
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...generalSettings, confirmDesktopQuit: false }),
      signal: AbortSignal.timeout(QUIT_REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`Could not save quit preference: ${response.status}`);
  }
}

export function createDesktopQuitController(deps: DesktopQuitDependencies) {
  let phase: "idle" | "checking" | "stopping" | "ready" = "idle";
  let bypass = false;
  let generation = 0;

  async function proceed(token: number): Promise<void> {
    try {
      if (!bypass) {
        let status: DesktopQuitStatus | null = null;
        try {
          status = await deps.readStatus();
        } catch (error) {
          deps.onError(error);
        }
        if (token !== generation) return;
        if (
          status === null ||
          (status.confirmDesktopQuit && status.runningAgentCount > 0)
        ) {
          const decision = await deps.confirm(
            status?.runningAgentCount ?? null,
          );
          if (token !== generation) return;
          if (!decision.quit) {
            phase = "idle";
            return;
          }
          if (decision.dontAskAgain) {
            try {
              await deps.disableConfirmation();
            } catch (error) {
              deps.onError(error);
            }
          }
        }
      }
      if (token !== generation) return;
      phase = "stopping";
      try {
        await deps.finishQuit();
      } finally {
        phase = "ready";
        deps.quitApplication();
      }
    } catch (error) {
      if (phase === "checking") phase = "idle";
      deps.onError(error);
    }
  }

  return {
    shouldCloseWindow(
      platform: NodeJS.Platform,
      isLastWindow: boolean,
    ): boolean {
      if (
        platform === "darwin" ||
        !isLastWindow ||
        phase === "ready" ||
        phase === "stopping"
      )
        return true;
      deps.requestQuit();
      return false;
    },
    beforeQuit(event: QuitEvent): void {
      if (phase === "ready") return;
      event.preventDefault();
      if (phase !== "idle") return;
      phase = "checking";
      void proceed(++generation);
    },
    bypassConfirmation(): void {
      bypass = true;
      if (phase === "checking") {
        phase = "idle";
        generation++;
      }
    },
    restoreConfirmation(): void {
      bypass = false;
    },
  };
}
