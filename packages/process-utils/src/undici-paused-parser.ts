export function isUndiciPausedParserFinishAssertion(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (!("code" in error) || error.code !== "ERR_ASSERTION") return false;
  if (!error.message.includes("assert(!this.paused)")) return false;
  const firstFrame = (error.stack ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("at "));
  return (
    firstFrame !== undefined &&
    /^at Parser\.finish \(.*undici.*\)$/u.test(firstFrame)
  );
}
