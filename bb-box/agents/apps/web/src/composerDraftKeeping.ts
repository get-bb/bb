// agents: the composer's drafts as the page keeps them (`frameStorage`, kept by the backend):
// the store's one value (every draft, and what goes with them) is kept as its parts, each draft
// under a key of its own, so that a keystroke writes one draft and not all of them, and no one
// value grows past what the backend keeps (256 KB). A draft's pictures are kept apart, as the
// page's own (`LOCAL_ONLY`): they last as long as the page, and are not sent to the backend.
import { frameStorage } from "@bb-box/agents-client/frameStorage";

/** Where each draft is kept, by its thread's key. */
export const COMPOSER_DRAFT_KEY_PREFIX = "agents:composer-draft:v1:";
/** Where a draft's pictures are kept, by its thread's key: the page's alone. */
const PICTURES_KEY_PREFIX = "agents:composer-draft-pictures:v1:";

type Kept = {
  state?: { draftsByThreadKey?: Record<string, unknown> } & Record<
    string,
    unknown
  >;
};

const keysOf = (prefix: string): string[] => {
  const keys: string[] = [];
  for (let index = 0; index < frameStorage.length; index++) {
    const key = frameStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
};
const draftKeys = () => keysOf(COMPOSER_DRAFT_KEY_PREFIX);

/**
 * Each draft as the store last read it or wrote it, by its key. A write leaves a draft the
 * store has not changed since as it is kept: changed elsewhere meanwhile (another tab, or the
 * page left a moment ago), and not read yet, it is not written over with the store's older copy
 * (K25). Nor is a draft the store has never read taken out.
 */
const seen = new Map<string, string>();

const parsed = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON: nothing the store wrote. It reads as nothing kept.
    return null;
  }
};

/**
 * The store's value as the backend keeps it: its drafts without their pictures, which do not
 * outlast the page (what the composer marks as a picture that may not be kept).
 */
export const keptComposerDrafts = (name: string) => readDrafts(name, false);

function readDrafts(name: string, withPictures: boolean): string | null {
  const kept = parsed(frameStorage.getItem(name)) as Kept | null;
  if (kept === null || typeof kept !== "object" || kept.state === undefined)
    return null;
  // Not a value taken apart here (which always says it has no drafts of its own): as it is.
  const own = kept.state.draftsByThreadKey;
  if (own === null || typeof own !== "object" || Object.keys(own).length > 0)
    return frameStorage.getItem(name);
  const drafts: Record<string, unknown> = {};
  seen.clear();
  for (const key of draftKeys()) {
    const text = frameStorage.getItem(key);
    const draft = parsed(text);
    if (draft === null || typeof draft !== "object") continue;
    if (text !== null) seen.set(key, text);
    const threadKey = key.slice(COMPOSER_DRAFT_KEY_PREFIX.length);
    const pictures = withPictures
      ? parsed(frameStorage.getItem(`${PICTURES_KEY_PREFIX}${threadKey}`))
      : null;
    drafts[threadKey] = Array.isArray(pictures)
      ? { ...draft, attachments: pictures }
      : draft;
  }
  return JSON.stringify({
    ...kept,
    state: { ...kept.state, draftsByThreadKey: drafts },
  });
}

/**
 * The store's value, under `name`, as `Storage` reads and writes it: put together from its
 * parts on reading, taken apart on writing.
 */
export const composerDraftStorage = {
  getItem: (name: string): string | null => readDrafts(name, true),
  setItem(name: string, value: string): void {
    const kept = parsed(value) as Kept | null;
    if (kept === null || typeof kept !== "object" || kept.state === undefined) {
      frameStorage.setItem(name, value);
      return;
    }
    const drafts = kept.state.draftsByThreadKey ?? {};
    const written = new Set<string>();
    for (const [threadKey, draft] of Object.entries(drafts)) {
      const key = `${COMPOSER_DRAFT_KEY_PREFIX}${threadKey}`;
      const { attachments, ...words } = draft as { attachments?: unknown[] };
      written.add(key);
      const text = JSON.stringify({ ...words, attachments: [] });
      if (seen.get(key) !== text) {
        seen.set(key, text);
        frameStorage.setItem(key, text);
      }
      if (attachments !== undefined && attachments.length > 0) {
        const picturesKey = `${PICTURES_KEY_PREFIX}${threadKey}`;
        written.add(picturesKey);
        frameStorage.setItem(picturesKey, JSON.stringify(attachments));
      }
    }
    for (const key of draftKeys()) {
      if (written.has(key) || !seen.has(key)) continue;
      seen.delete(key);
      frameStorage.removeItem(key);
    }
    for (const key of keysOf(PICTURES_KEY_PREFIX))
      if (!written.has(key)) frameStorage.removeItem(key);
    frameStorage.setItem(
      name,
      JSON.stringify({
        ...kept,
        state: { ...kept.state, draftsByThreadKey: {} },
      }),
    );
  },
  removeItem(name: string): void {
    seen.clear();
    for (const key of [...draftKeys(), ...keysOf(PICTURES_KEY_PREFIX)])
      frameStorage.removeItem(key);
    frameStorage.removeItem(name);
  },
};
