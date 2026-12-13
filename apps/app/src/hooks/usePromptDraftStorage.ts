import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { PromptTextMention } from "@bb/domain";
import type { PromptDraftAttachment, PromptDraftState } from "@bb/client-core";
import {
  arePromptDraftStatesEqual,
  emptyPromptDraftState,
  isPromptDraftEmpty,
  mergeUnsentPromptDraft,
  parsePromptDraftStorage,
  promptDraftToInput,
  serializePromptDraftStorage,
} from "@bb/client-core";

const PROMPT_DRAFT_STORAGE_PREFIX = "bb.promptbox.contents";
const PROMPT_DRAFT_STORAGE_VERSION = "3";
const PROMPT_DRAFT_PERSIST_DEBOUNCE_MS = 250;

export type PromptDraftScope =
  | { kind: "automation-edit"; automationId: string }
  | { kind: "new-thread" }
  | { kind: "plugin-new-thread"; key: string }
  | { kind: "plugin-follow-up"; key: string }
  | { kind: "thread"; projectId: string; threadId: string };

interface PromptDraftCacheEntry {
  rawValue: string | null;
  draft: PromptDraftState;
}

type PromptDraftListener = () => void;

interface PromptDraftWriteOptions {
  persist: "immediate" | "deferred";
}

const EMPTY_PROMPT_DRAFT = emptyPromptDraftState();
const promptDraftCache = new Map<string, PromptDraftCacheEntry>();
const promptDraftSubscribers = new Map<string, Set<PromptDraftListener>>();
const pendingPromptDraftStorageKeys = new Set<string>();
const promptDraftPersistTimers = new Map<string, number>();
let promptDraftStorageObserverInitialized = false;

function normalizeStorageSegment(value: string): string {
  return encodeURIComponent(value.trim());
}

function readPromptDraft(storageKey: string | null): PromptDraftState {
  if (!storageKey || typeof window === "undefined") {
    return EMPTY_PROMPT_DRAFT;
  }

  if (pendingPromptDraftStorageKeys.has(storageKey)) {
    return promptDraftCache.get(storageKey)?.draft ?? EMPTY_PROMPT_DRAFT;
  }

  const cachedEntry = promptDraftCache.get(storageKey);
  const rawValue = readStoredPromptDraftValue(
    storageKey,
    cachedEntry?.rawValue,
  );
  if (cachedEntry && cachedEntry.rawValue === rawValue) {
    return cachedEntry.draft;
  }

  const draft = parsePromptDraftStorage(rawValue);
  promptDraftCache.set(storageKey, {
    rawValue,
    draft,
  });
  return draft;
}

function emitPromptDraftChange(storageKey: string): void {
  const listeners = promptDraftSubscribers.get(storageKey);
  if (!listeners || listeners.size === 0) return;

  for (const listener of listeners) {
    listener();
  }
}

function clearPromptDraftPersistTimer(storageKey: string): void {
  const timerId = promptDraftPersistTimers.get(storageKey);
  if (timerId === undefined || typeof window === "undefined") return;

  window.clearTimeout(timerId);
  promptDraftPersistTimers.delete(storageKey);
}

function persistPromptDraftCache(storageKey: string): boolean {
  if (typeof window === "undefined") return false;

  clearPromptDraftPersistTimer(storageKey);
  const cachedEntry = promptDraftCache.get(storageKey);
  const serialized = serializePromptDraftStorage(
    cachedEntry?.draft ?? EMPTY_PROMPT_DRAFT,
  );
  try {
    if (serialized === null) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, serialized);
    }
    if (cachedEntry) cachedEntry.rawValue = serialized;
    pendingPromptDraftStorageKeys.delete(storageKey);
    return true;
  } catch (error) {
    pendingPromptDraftStorageKeys.add(storageKey);
    if (cachedEntry)
      cachedEntry.rawValue = readStoredPromptDraftValue(storageKey);
    console.warn(
      `[prompt-draft] could not persist draft for ${storageKey}; keeping it in memory only`,
      error,
    );
    return false;
  }
}

function readStoredPromptDraftValue(
  storageKey: string,
  fallback: string | null = null,
): string | null {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return fallback;
  }
}

function schedulePromptDraftPersist(storageKey: string): void {
  if (typeof window === "undefined") return;

  clearPromptDraftPersistTimer(storageKey);
  pendingPromptDraftStorageKeys.add(storageKey);
  const timerId = window.setTimeout(() => {
    persistPromptDraftCache(storageKey);
  }, PROMPT_DRAFT_PERSIST_DEBOUNCE_MS);
  promptDraftPersistTimers.set(storageKey, timerId);
}

export function flushPendingPromptDraftPersists(): boolean {
  let persisted = true;
  for (const storageKey of Array.from(pendingPromptDraftStorageKeys)) {
    if (!persistPromptDraftCache(storageKey)) persisted = false;
  }
  return persisted;
}

function ensurePromptDraftStorageObserver(): void {
  if (promptDraftStorageObserverInitialized || typeof window === "undefined") {
    return;
  }

  promptDraftStorageObserverInitialized = true;
  window.addEventListener("storage", (event) => {
    if (!event.key) return;
    if (pendingPromptDraftStorageKeys.has(event.key)) return;
    promptDraftCache.delete(event.key);
    emitPromptDraftChange(event.key);
  });
  window.addEventListener("pagehide", flushPendingPromptDraftPersists);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPendingPromptDraftPersists();
    }
  });
}

function subscribePromptDraft(
  storageKey: string | null,
  listener: PromptDraftListener,
): () => void {
  if (!storageKey) {
    return () => {};
  }

  ensurePromptDraftStorageObserver();

  let listeners = promptDraftSubscribers.get(storageKey);
  if (!listeners) {
    listeners = new Set();
    promptDraftSubscribers.set(storageKey, listeners);
  }

  listeners.add(listener);
  return () => {
    const existingListeners = promptDraftSubscribers.get(storageKey);
    if (!existingListeners) return;

    existingListeners.delete(listener);
    if (existingListeners.size === 0) {
      promptDraftSubscribers.delete(storageKey);
    }
  };
}

function writePromptDraft(
  storageKey: string | null,
  value: PromptDraftState,
  options: PromptDraftWriteOptions = { persist: "immediate" },
): void {
  if (!storageKey || typeof window === "undefined") return;

  promptDraftCache.set(storageKey, {
    rawValue: null,
    draft: isPromptDraftEmpty(value) ? EMPTY_PROMPT_DRAFT : value,
  });
  if (options.persist === "deferred") {
    schedulePromptDraftPersist(storageKey);
  } else {
    persistPromptDraftCache(storageKey);
  }
  emitPromptDraftChange(storageKey);
}

function seedPromptDraftIfEmpty(
  storageKey: string | null,
  value: PromptDraftState,
): boolean {
  if (
    !storageKey ||
    typeof window === "undefined" ||
    isPromptDraftEmpty(value)
  ) {
    return false;
  }

  if (!isPromptDraftEmpty(readPromptDraft(storageKey))) {
    return false;
  }

  writePromptDraft(storageKey, value);
  return true;
}

function getPromptDraftStorageKey(scope: PromptDraftScope): string {
  if (scope.kind === "automation-edit") {
    const normalizedAutomationId = normalizeStorageSegment(scope.automationId);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-automation-edit-${normalizedAutomationId}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "new-thread") {
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-draft-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "plugin-new-thread") {
    const normalizedKey = normalizeStorageSegment(scope.key);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-plugin-draft-${normalizedKey}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  if (scope.kind === "plugin-follow-up") {
    const normalizedKey = normalizeStorageSegment(scope.key);
    return `${PROMPT_DRAFT_STORAGE_PREFIX}-plugin-follow-up-${normalizedKey}-${PROMPT_DRAFT_STORAGE_VERSION}`;
  }
  const normalizedProjectId = normalizeStorageSegment(scope.projectId);
  const normalizedThreadId = normalizeStorageSegment(scope.threadId);
  return `${PROMPT_DRAFT_STORAGE_PREFIX}-${normalizedProjectId}-${normalizedThreadId}-${PROMPT_DRAFT_STORAGE_VERSION}`;
}

export function insertDraftAttachment(
  draft: PromptDraftState,
  attachment: PromptDraftAttachment,
  followingPaths?: readonly string[],
): PromptDraftState {
  if (draft.attachments.some((item) => item.path === attachment.path))
    return draft;
  const attachments = [...draft.attachments];
  const index = attachments.findIndex((item) =>
    followingPaths?.includes(item.path),
  );
  attachments.splice(index < 0 ? attachments.length : index, 0, attachment);
  return { ...draft, attachments };
}

export interface PromptDraftController {
  storageKey: string;
  getCurrent: () => PromptDraftState;
  subscribe: (listener: () => void) => () => void;
  setDraft: (draft: PromptDraftState) => void;
  setTextAndMentions: (
    nextText: string,
    nextMentions: PromptTextMention[],
  ) => void;
  setAttachments: (attachments: PromptDraftAttachment[]) => void;
  addAttachment: (
    attachment: PromptDraftAttachment,
    followingPaths?: readonly string[],
  ) => void;
  updateAttachments: (
    update: (attachments: PromptDraftAttachment[]) => PromptDraftAttachment[],
  ) => void;
  clear: () => void;
  clearIfCurrentMatches: (expectedDraft: PromptDraftState) => boolean;
  seedIfEmpty: (nextDraft: PromptDraftState) => void;
  restoreUnsent: (unsentDraft: PromptDraftState) => void;
}

type PromptDraftSendTarget = Pick<
  PromptDraftController,
  "clearIfCurrentMatches" | "restoreUnsent"
>;

export async function sendPromptDraft<Result>(
  target: PromptDraftSendTarget,
  submittedDraft: PromptDraftState,
  send: () => Promise<Result>,
): Promise<Result> {
  const cleared = target.clearIfCurrentMatches(submittedDraft);
  try {
    return await send();
  } catch (error) {
    if (cleared) {
      target.restoreUnsent(submittedDraft);
    }
    throw error;
  }
}

function createPromptDraftController(
  storageKey: string,
): PromptDraftController {
  return {
    storageKey,
    getCurrent: () => readPromptDraft(storageKey),
    subscribe: (listener) => subscribePromptDraft(storageKey, listener),
    setDraft: (draft) => writePromptDraft(storageKey, draft),
    setTextAndMentions: (nextText, nextMentions) => {
      writePromptDraft(
        storageKey,
        {
          ...readPromptDraft(storageKey),
          text: nextText,
          mentions: nextMentions,
        },
        { persist: "deferred" },
      );
    },
    setAttachments: (attachments) => {
      writePromptDraft(storageKey, {
        ...readPromptDraft(storageKey),
        attachments,
      });
    },
    addAttachment: (attachment, followingPaths) => {
      const currentDraft = readPromptDraft(storageKey);
      const next = insertDraftAttachment(
        currentDraft,
        attachment,
        followingPaths,
      );
      if (next !== currentDraft) writePromptDraft(storageKey, next);
    },
    updateAttachments: (update) => {
      const currentDraft = readPromptDraft(storageKey);
      writePromptDraft(storageKey, {
        ...currentDraft,
        attachments: update(currentDraft.attachments),
      });
    },
    clear: () => writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT),
    clearIfCurrentMatches: (expectedDraft) => {
      if (
        !arePromptDraftStatesEqual(readPromptDraft(storageKey), expectedDraft)
      ) {
        return false;
      }

      writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT);
      return true;
    },
    seedIfEmpty: (nextDraft) => {
      seedPromptDraftIfEmpty(storageKey, nextDraft);
    },
    restoreUnsent: (unsentDraft) => {
      writePromptDraft(
        storageKey,
        mergeUnsentPromptDraft(unsentDraft, readPromptDraft(storageKey)),
      );
    },
  };
}

export function getPromptDraftAccessor(
  scope: PromptDraftScope,
): PromptDraftController {
  return createPromptDraftController(getPromptDraftStorageKey(scope));
}

export function usePromptDraftController(
  scope: PromptDraftScope,
): PromptDraftController {
  const storageKey = getPromptDraftStorageKey(scope);
  return useMemo(() => createPromptDraftController(storageKey), [storageKey]);
}

type PromptDraftSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe"
>;

export function usePromptDraftSnapshot(
  source: PromptDraftSource,
): PromptDraftState {
  return useSyncExternalStore(
    source.subscribe,
    source.getCurrent,
    () => EMPTY_PROMPT_DRAFT,
  );
}

export function usePromptDraftInputEmpty(source: PromptDraftSource): boolean {
  return useSyncExternalStore(
    source.subscribe,
    () => promptDraftToInput(source.getCurrent()).length === 0,
    () => true,
  );
}

export function usePromptDraftStorage(scope: PromptDraftScope) {
  const controller = usePromptDraftController(scope);
  const draft = usePromptDraftSnapshot(controller);

  return useMemo(
    () => ({
      ...controller,
      value: draft.text,
      text: draft.text,
      mentions: draft.mentions,
      attachments: draft.attachments,
    }),
    [controller, draft.attachments, draft.mentions, draft.text],
  );
}

export function usePromptDraftHasInput(scope: PromptDraftScope): boolean {
  const storageKey = getPromptDraftStorageKey(scope);

  return useSyncExternalStore(
    useCallback(
      (listener) => subscribePromptDraft(storageKey, listener),
      [storageKey],
    ),
    useCallback(
      () => !isPromptDraftEmpty(readPromptDraft(storageKey)),
      [storageKey],
    ),
    () => false,
  );
}

interface PromptDraftThreadRef {
  id: string;
  projectId: string;
}

interface PromptDraftThreadSubscription {
  storageKey: string;
  threadId: string;
}

function getEmptyPresenceSnapshot(): string {
  return "";
}

function readPromptDraftPresenceBit(storageKey: string): "0" | "1" {
  return isPromptDraftEmpty(readPromptDraft(storageKey)) ? "0" : "1";
}

function createPromptDraftPresenceStore(
  subscriptions: readonly PromptDraftThreadSubscription[],
): {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => string;
} {
  let bits: ("0" | "1")[] | null = null;
  let snapshot: string | null = null;
  const refresh = (): string => {
    bits = subscriptions.map(({ storageKey }) =>
      readPromptDraftPresenceBit(storageKey),
    );
    snapshot = bits.join("");
    return snapshot;
  };
  return {
    getSnapshot: () => snapshot ?? refresh(),
    subscribe: (listener) => {
      snapshot = null;
      bits = null;
      const unsubscribe = subscriptions.map(({ storageKey }, index) =>
        subscribePromptDraft(storageKey, () => {
          const bit = readPromptDraftPresenceBit(storageKey);
          if (bits !== null && bits[index] === bit) return;
          if (bits === null) {
            refresh();
          } else {
            bits[index] = bit;
            snapshot = bits.join("");
          }
          listener();
        }),
      );
      return () => {
        for (const stopListening of unsubscribe) {
          stopListening();
        }
      };
    },
  };
}

export function usePromptDraftInputThreadIds(
  threads: readonly PromptDraftThreadRef[],
): ReadonlySet<string> {
  const nextSubscriptions = useMemo<PromptDraftThreadSubscription[]>(() => {
    const seenStorageKeys = new Set<string>();
    const next: PromptDraftThreadSubscription[] = [];
    for (const thread of threads) {
      const storageKey = getPromptDraftStorageKey({
        kind: "thread",
        projectId: thread.projectId,
        threadId: thread.id,
      });
      if (!storageKey || seenStorageKeys.has(storageKey)) continue;

      seenStorageKeys.add(storageKey);
      next.push({ storageKey, threadId: thread.id });
    }
    return next;
  }, [threads]);
  const [subscriptions, setSubscriptions] = useState(nextSubscriptions);
  if (
    subscriptions.length !== nextSubscriptions.length ||
    subscriptions.some(
      (subscription, index) =>
        subscription.storageKey !== nextSubscriptions[index]?.storageKey ||
        subscription.threadId !== nextSubscriptions[index]?.threadId,
    )
  ) {
    setSubscriptions(nextSubscriptions);
  }

  const presenceStore = useMemo(
    () => createPromptDraftPresenceStore(subscriptions),
    [subscriptions],
  );
  const presenceSnapshot = useSyncExternalStore(
    presenceStore.subscribe,
    presenceStore.getSnapshot,
    getEmptyPresenceSnapshot,
  );

  return useMemo(() => {
    const threadIds = new Set<string>();
    subscriptions.forEach(({ threadId }, index) => {
      if (presenceSnapshot[index] === "1") {
        threadIds.add(threadId);
      }
    });
    return threadIds;
  }, [presenceSnapshot, subscriptions]);
}
