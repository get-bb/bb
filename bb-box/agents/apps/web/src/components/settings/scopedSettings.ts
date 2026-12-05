import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "@bb-box/agents-protocol";
import {
  ClientSettingsSchema,
  type ClientSettingsPatch,
} from "@bb-box/agents-shared/types";
import type { ConnectionPresentation } from "@bb-box/agents-client/connection";

/** A change to settings: the person's (`AppSettings`, on the server) and this device's. */
export type ScopedSettingsPatch = Partial<AppSettings> & ClientSettingsPatch;

interface ScopedSettingsEnvironment {
  readonly label: string;
  readonly connection: { readonly phase: ConnectionPresentation["phase"] };
}

const APP_KEYS = new Set<string>(Object.keys(DEFAULT_APP_SETTINGS));
const CLIENT_KEYS = new Set<string>(Object.keys(ClientSettingsSchema.fields));

/** The server settings are written to: while it is connected. */
export function connectedSettingsEnvironment<
  T extends ScopedSettingsEnvironment,
>(environment: T | null): T | null {
  return environment !== null && environment.connection.phase === "connected"
    ? environment
    : null;
}

/**
 * What of a change is the device's and what the person's. The person's part is dropped while
 * the server is not connected; a change with nothing left says why.
 */
export function planScopedSettingsPatch(
  environment: ScopedSettingsEnvironment | null,
  patch: ScopedSettingsPatch,
) {
  const clientPatch = Object.fromEntries(
    Object.entries(patch).filter(
      ([key]) => CLIENT_KEYS.has(key) && !APP_KEYS.has(key),
    ),
  ) as ClientSettingsPatch;
  const appPatch = Object.fromEntries(
    Object.entries(patch).filter(([key]) => APP_KEYS.has(key)),
  ) as Partial<AppSettings>;
  const connected = connectedSettingsEnvironment(environment);
  const appWrite =
    Object.keys(appPatch).length === 0 || !connected ? null : appPatch;
  const hasClientWrite = Object.keys(clientPatch).length > 0;
  const hasWrite = hasClientWrite || appWrite !== null;
  const unavailableReason =
    hasWrite || Object.keys(patch).length === 0
      ? null
      : "Connect an environment to save this setting.";
  return { clientPatch, hasClientWrite, appWrite, unavailableReason };
}
