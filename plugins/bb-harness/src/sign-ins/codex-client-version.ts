const LATEST_CODEX_RELEASE_URL =
  "https://registry.npmjs.org/@openai/codex/latest";
export const CODEX_CLIENT_VERSION_FLOOR = "0.177.1";
const CHECK_EVERY_MS = 6 * 60 * 60 * 1_000;
const CHECK_TIMEOUT_MS = 10_000;
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/u;

export type CodexClientVersion = (signal?: AbortSignal) => Promise<string>;

export interface CodexClientVersionArgs {
  fetch: typeof fetch;
  now: () => number;
}

function partsOf(version: string): [number, number, number] | undefined {
  const match = VERSION.exec(version);
  if (match === null) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function newerVersion(a: string, b: string): string {
  const left = partsOf(a);
  const right = partsOf(b);
  if (left === undefined) {
    return b;
  }
  if (right === undefined) {
    return a;
  }
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference > 0 ? a : b;
    }
  }
  return a;
}

async function latestRelease(
  args: CodexClientVersionArgs,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const response = await args.fetch(LATEST_CODEX_RELEASE_URL, {
    headers: { accept: "application/json" },
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  });
  if (!response.ok) {
    return undefined;
  }
  const body: unknown = await response.json();
  const version =
    typeof body === "object" && body !== null && "version" in body
      ? body.version
      : undefined;
  return typeof version === "string" && partsOf(version) !== undefined
    ? version
    : undefined;
}

export function codexClientVersion(
  args: CodexClientVersionArgs,
): CodexClientVersion {
  let known = CODEX_CLIENT_VERSION_FLOOR;
  let checkedAt: number | undefined;
  let checking: Promise<string> | undefined;
  return async (signal) => {
    if (checkedAt !== undefined && args.now() - checkedAt < CHECK_EVERY_MS) {
      return known;
    }
    checking ??= (async () => {
      try {
        const latest = await latestRelease(args, signal);
        if (latest !== undefined) {
          known = newerVersion(latest, known);
        }
      } catch {
        return known;
      } finally {
        checkedAt = args.now();
        checking = undefined;
      }
      return known;
    })();
    return checking;
  };
}
