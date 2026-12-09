export const APP_SURFACE_HEADER_NAME = "x-bb-app-surface";
export const APP_SURFACE_ENV_NAME = "BB_APP_SURFACE";

export const APP_SURFACE_VALUES = ["desktop", "web"] as const;
export type AppSurface = (typeof APP_SURFACE_VALUES)[number];

const REQUEST_APP_SURFACE_VALUES = [
  ...APP_SURFACE_VALUES,
  "api",
  "mobile",
] as const;
export type RequestAppSurface = (typeof REQUEST_APP_SURFACE_VALUES)[number];

export const APP_SURFACE_DESKTOP: AppSurface = "desktop";
export const APP_SURFACE_WEB: AppSurface = "web";
export const APP_SURFACE_API: RequestAppSurface = "api";

export function parseAppSurface(
  value: string | null | undefined,
): AppSurface | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const trimmedValue = value.trim();
  return APP_SURFACE_VALUES.find((surface) => surface === trimmedValue);
}

export function parseRequestAppSurface(
  value: string | null | undefined,
): RequestAppSurface | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const trimmedValue = value.trim();
  return REQUEST_APP_SURFACE_VALUES.find((surface) => surface === trimmedValue);
}

export function formatAppSurfaceValues(): string {
  return APP_SURFACE_VALUES.join(", ");
}

export const CLI_REQUEST_HEADER_NAME = "x-bb-cli";
export const CALLER_THREAD_HEADER_NAME = "x-bb-caller-thread";
export const CALLER_THREAD_TOKEN_HEADER_NAME = "x-bb-caller-thread-token";
export const THREAD_TOKEN_ENV_NAME = "BB_THREAD_TOKEN";
