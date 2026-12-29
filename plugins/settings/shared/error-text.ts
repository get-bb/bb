const NO_CONNECTION =
  "Could not reach the server. Check that it is running and try again.";

function readText(value: unknown): string | null {
  if (typeof value === "string")
    return value.replace(/\s+/gu, " ").trim() || null;
  return typeof value === "object" && value !== null && "message" in value
    ? readText(value.message)
    : null;
}

export function httpErrorCode(error: unknown): string | null {
  const code = error instanceof Error ? Reflect.get(error, "code") : null;
  return typeof code === "string" ? code : null;
}

export function httpErrorText(error: unknown): string | null {
  if (
    !(error instanceof Error) ||
    typeof Reflect.get(error, "status") !== "number"
  )
    return null;
  return (
    readText(Reflect.get(error, "body")) ??
    readText(error.message.replace(/^HTTP \d{3}:\s*/u, ""))
  );
}

export function errorText(error: unknown, fallback: string): string {
  if (
    error instanceof Error &&
    typeof Reflect.get(error, "status") !== "number"
  )
    return /failed to fetch|load failed|networkerror/iu.test(error.message)
      ? NO_CONNECTION
      : (readText(error.message) ?? fallback);
  return httpErrorText(error) ?? fallback;
}
