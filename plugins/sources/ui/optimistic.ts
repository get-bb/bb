import { sourceTarget, type ThreadSource } from "../contract";

export interface AddPrediction {
  target: string;
  title: string | null;
  pinned: boolean;
}

function listedAt(source: ThreadSource): number {
  return source.chosenAt ?? source.firstSeenAt;
}

function arrange(
  pinned: readonly ThreadSource[],
  unpinned: readonly ThreadSource[],
): ThreadSource[] {
  return [...pinned, ...unpinned];
}

function split(sources: readonly ThreadSource[]): {
  pinned: ThreadSource[];
  unpinned: ThreadSource[];
} {
  return {
    pinned: sources.filter((source) => source.pinned),
    unpinned: sources.filter((source) => !source.pinned),
  };
}

function linkUrl(target: string): string | null {
  const trimmed = target.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    return new URL(trimmed).href;
  } catch {
    return null;
  }
}

function insertUnpinned(
  unpinned: readonly ThreadSource[],
  source: ThreadSource,
): ThreadSource[] {
  const at = unpinned.findIndex((other) => listedAt(other) < listedAt(source));
  return at === -1
    ? [...unpinned, source]
    : [...unpinned.slice(0, at), source, ...unpinned.slice(at)];
}

export function predictAdd(
  sources: readonly ThreadSource[],
  { target, title, pinned }: AddPrediction,
): ThreadSource[] {
  const url = linkUrl(target);
  const key = url ?? target.trim();
  const existing = sources.find((source) => sourceTarget(source) === key);
  const newest = Math.max(0, ...sources.map(listedAt)) + 1;
  let source: ThreadSource;
  if (existing !== undefined) {
    source = {
      ...existing,
      title: title ?? existing.title,
      kinds: existing.kinds.includes("added")
        ? existing.kinds
        : [...existing.kinds, "added"],
      chosenAt: newest,
      pinned: existing.pinned || pinned,
    };
  } else if (url !== null) {
    source = {
      type: "link",
      url,
      host: new URL(url).host,
      title,
      kinds: ["added"],
      mentions: 1,
      pinned,
      firstSeenAt: newest,
      lastSeenAt: newest,
      chosenAt: newest,
    };
  } else {
    return [...sources];
  }
  if (existing?.pinned === true) {
    return sources.map((other) => (other === existing ? source : other));
  }
  const rest = split(sources.filter((other) => other !== existing));
  return source.pinned
    ? arrange([source, ...rest.pinned], rest.unpinned)
    : arrange(rest.pinned, [source, ...rest.unpinned]);
}

export function predictRemove(
  sources: readonly ThreadSource[],
  target: string,
): ThreadSource[] {
  return sources.filter((source) => sourceTarget(source) !== target);
}

export function predictSetPinned(
  sources: readonly ThreadSource[],
  target: string,
  pinned: boolean,
): ThreadSource[] {
  const existing = sources.find((source) => sourceTarget(source) === target);
  if (existing === undefined || existing.pinned === pinned) return [...sources];
  const rest = split(sources.filter((source) => source !== existing));
  const source = { ...existing, pinned };
  return pinned
    ? arrange([source, ...rest.pinned], rest.unpinned)
    : arrange(rest.pinned, insertUnpinned(rest.unpinned, source));
}

export function predictMovePinned(
  sources: readonly ThreadSource[],
  target: string,
  before: string | null,
): ThreadSource[] {
  const { pinned, unpinned } = split(sources);
  const moving = pinned.find((source) => sourceTarget(source) === target);
  if (moving === undefined || before === target) return [...sources];
  const rest = pinned.filter((source) => source !== moving);
  const at =
    before === null
      ? rest.length
      : rest.findIndex((source) => sourceTarget(source) === before);
  if (at === -1) return [...sources];
  return arrange([...rest.slice(0, at), moving, ...rest.slice(at)], unpinned);
}
