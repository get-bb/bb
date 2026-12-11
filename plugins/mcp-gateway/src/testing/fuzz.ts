export interface Random {
  readonly seed: number;
  next(): number;
  int(min: number, max: number): number;
  bool(chance?: number): boolean;
  pick<T>(items: readonly T[]): T;
  string(maxLength?: number, alphabet?: string): string;
  json(depth?: number): unknown;
  split(text: string, pieces?: number): string[];
}

const NASTY = [
  "",
  " ",
  "\u0000",
  "\r",
  "\n",
  "\r\n",
  "__",
  "..",
  "../",
  "%2F",
  "%00",
  "=?base64?",
  "?=",
  "+",
  ".",
  "/",
  "ui://",
  "skill://",
  "\u00e9",
  "\u{1F600}",
  "\ud800",
  "\ufeff",
  "constructor",
  "__proto__",
  "data:",
  "event:",
  ":",
  '"',
  "\\",
  "{",
  "}",
  "[",
  "]",
];

const PLAIN = "abcdefghijklmnopqrstuvwxyz_-0123456789ABCXYZ";

export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number =>
    min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  };
  const string = (maxLength = 24, alphabet = PLAIN): string => {
    let text = "";
    const length = int(0, maxLength);
    while (text.length < length) {
      text +=
        next() < 0.15 ? pick(NASTY) : alphabet[int(0, alphabet.length - 1)];
    }
    return text;
  };
  const json = (depth = 3): unknown => {
    const kind = int(0, depth > 0 ? 9 : 6);
    switch (kind) {
      case 0:
        return null;
      case 1:
        return next() < 0.5;
      case 2:
        return int(-1000, 1000);
      case 3:
        return pick([
          0,
          -0,
          1.5,
          1e308,
          -1e308,
          2 ** 53 + 1,
          Number.MAX_SAFE_INTEGER,
        ]);
      case 4:
      case 5:
        return string();
      case 6:
        return pick(NASTY);
      case 7: {
        const items: unknown[] = [];
        for (let index = int(0, 4); index > 0; index -= 1)
          items.push(json(depth - 1));
        return items;
      }
      default: {
        const object: Record<string, unknown> = {};
        for (let index = int(0, 5); index > 0; index -= 1) {
          object[next() < 0.3 ? pick(NASTY) : string(8)] = json(depth - 1);
        }
        return object;
      }
    }
  };
  const split = (text: string, pieces = int(1, 8)): string[] => {
    const cuts = new Set<number>();
    for (let index = 1; index < pieces; index += 1)
      cuts.add(int(0, text.length));
    const sorted = [...cuts].sort((a, b) => a - b);
    const parts: string[] = [];
    let from = 0;
    for (const cut of sorted) {
      parts.push(text.slice(from, cut));
      from = cut;
    }
    parts.push(text.slice(from));
    return parts;
  };
  return {
    seed,
    next,
    int,
    bool: (chance = 0.5) => next() < chance,
    pick,
    string,
    json,
    split,
  };
}

export const DEFAULT_FUZZ_SEED = 85;

export function fuzzSettings(defaultRuns: number): {
  seed: number;
  runs: number;
} {
  const seed = Number(process.env.FUZZ_SEED ?? DEFAULT_FUZZ_SEED);
  const runs = Number(process.env.FUZZ_RUNS ?? defaultRuns);
  return {
    seed: Number.isFinite(seed) ? seed : DEFAULT_FUZZ_SEED,
    runs: Number.isFinite(runs) && runs > 0 ? runs : defaultRuns,
  };
}

export async function fuzz(
  name: string,
  defaultRuns: number,
  check: (random: Random, run: number) => void | Promise<void>,
): Promise<void> {
  const { seed, runs } = fuzzSettings(defaultRuns);
  for (let run = 0; run < runs; run += 1) {
    const caseSeed = (seed * 1_000_003 + run) >>> 0;
    try {
      await check(createRandom(caseSeed), run);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${name}: case ${run} failed; replay with FUZZ_SEED=${seed} FUZZ_RUNS=${run + 1}\n${reason}`,
        { cause: error },
      );
    }
  }
}
