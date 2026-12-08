import type { BbNavigate } from "@get-bb/plugin-sdk/app";
import {
  usageSignInFinishOutputSchema,
  usageSignInStartOutputSchema,
  type UsageSignInFinish,
  type UsageSignInStart,
} from "./usage-sign-in-schema.js";

const SOURCE_MACHINE_PREFIX = "source:";

export function sourcePluginId(
  machineId: string | null | undefined,
): string | null {
  return machineId?.startsWith(SOURCE_MACHINE_PREFIX)
    ? machineId.slice(SOURCE_MACHINE_PREFIX.length) || null
    : null;
}

export type PluginManagementNavigate = BbNavigate & {
  experimental_toPluginManagement?: (pluginId: string) => void;
};

export function openSourcePluginSettings(
  navigate: PluginManagementNavigate,
  ownPluginId: string,
  pluginId: string,
  assign: (href: string) => void = (href) => window.location.assign(href),
): void {
  if (typeof navigate.experimental_toPluginManagement === "function") {
    navigate.experimental_toPluginManagement(pluginId);
    return;
  }
  const ownHref = navigate.experimental_settingsHref();
  const ownSegment = "/" + encodeURIComponent(ownPluginId);
  const href = ownHref.endsWith(ownSegment)
    ? ownHref.slice(0, -ownSegment.length) + "/" + encodeURIComponent(pluginId)
    : null;
  if (href !== null) assign(href);
}

export type SourceSignInStart = UsageSignInStart;
export type SourceSignInFinish = UsageSignInFinish;

async function callOwnRpc<T>(
  ownPluginId: string,
  method: "startSignIn" | "finishSignIn",
  input: unknown,
  parse: (value: unknown) => T,
): Promise<T> {
  const response = await fetch(
    `/api/v1/plugins/${encodeURIComponent(ownPluginId)}/rpc/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(60_000),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  const result =
    response.ok && typeof body === "object" && body !== null
      ? Reflect.get(body, "result")
      : undefined;
  if (result === undefined) {
    const error =
      typeof body === "object" && body !== null
        ? Reflect.get(body, "error")
        : null;
    const message =
      typeof error === "string"
        ? error
        : typeof error === "object" && error !== null
          ? Reflect.get(error, "message")
          : null;
    throw new Error(
      typeof message === "string" ? message : "Sign-in could not start.",
    );
  }
  return parse(result);
}

export function startSourceSignIn(
  ownPluginId: string,
  input: { pluginId: string; resourceId: string },
): Promise<SourceSignInStart> {
  return callOwnRpc(ownPluginId, "startSignIn", input, (value) =>
    usageSignInStartOutputSchema.parse(value),
  );
}

export function finishSourceSignIn(
  ownPluginId: string,
  input: {
    pluginId: string;
    resourceId: string;
    sessionId: string;
    code: string | null;
  },
): Promise<SourceSignInFinish> {
  return callOwnRpc(ownPluginId, "finishSignIn", input, (value) =>
    usageSignInFinishOutputSchema.parse(value),
  );
}

export function sourceResourceId(
  providerId: string,
  pluginId: string,
): string | null {
  const prefix = pluginId + ":";
  return providerId.startsWith(prefix)
    ? providerId.slice(prefix.length) || null
    : null;
}
