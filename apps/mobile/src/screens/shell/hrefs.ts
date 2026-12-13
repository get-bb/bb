import type { Href } from "expo-router";
import { addServerPath, webViewShellPath } from "@/lib/links";

type HrefParams = Record<string, string | undefined>;

function untypedHref(pathname: string, params?: HrefParams): Href {
  const definedParams = params
    ? Object.fromEntries(
        Object.entries(params).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      )
    : undefined;
  const href: { pathname: string; params?: Record<string, string> } = {
    pathname,
    ...(definedParams && Object.keys(definedParams).length > 0
      ? { params: definedParams }
      : {}),
  };
  return href as Href;
}

export function firstParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function rawPathHref(path: string): Href {
  return path as Href;
}

export function webViewShellHref(
  params: { profileId?: string; path?: string } = {},
): Href {
  return rawPathHref(webViewShellPath(params));
}

interface ConnectEnrollHrefParams {
  code?: string;
  serverUrl?: string;
  apex?: string;
  profileId?: string;
}

export function connectEnrollHref(params: ConnectEnrollHrefParams = {}): Href {
  return untypedHref("/connect", {
    code: params.code,
    serverUrl: params.serverUrl,
    apex: params.apex,
    profileId: params.profileId,
  });
}

export function addServerHref(params: {
  profileId?: string;
  serverUrl?: string;
  next?: string;
}): Href {
  return rawPathHref(addServerPath(params));
}

type SettingsSectionRoute = "device" | "appearance" | "notifications";

export function settingsSectionHref(section: SettingsSectionRoute): Href {
  return untypedHref(`/settings/${section}`);
}
