import { atom, getDefaultStore, type PrimitiveAtom } from "jotai";

import type { ServiceClient } from "@get-bb/plugin-sdk/next";
import type { layout } from "../../shared/layout.js";
import {
  getPreferenceDefault,
  parseStoredPreferenceValue,
  PREFERENCE_KEYS,
  preferencesChangedSignalSchema,
  type PreferenceKey,
  type PreferenceValue,
  type PreferenceValues,
} from "../../shared/preferences.js";

const WRITE_DEBOUNCE_MS = 150;

export function preferencesMirrorStorageKey(pluginId: string): string {
  return `bb.${pluginId}.preferences.v1`;
}

type PreferencesStore = ReturnType<typeof getDefaultStore>;
type Write = ServiceClient<typeof layout>["set"];

interface SyncState {
  valueAtoms: Map<PreferenceKey, PrimitiveAtom<unknown>>;
  readyAtom: PrimitiveAtom<boolean>;
  pendingWrites: Map<
    PreferenceKey,
    {
      timer: ReturnType<typeof setTimeout> | null;
      inFlight: boolean;
      value: unknown;
    }
  >;
  write: Write | null;
  store: PreferencesStore | null;
  pluginId: string | null;
  origin: string;
}

function createOrigin(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function createSyncState(): SyncState {
  return {
    valueAtoms: new Map(),
    readyAtom: atom(false),
    pendingWrites: new Map(),
    write: null,
    store: null,
    pluginId: null,
    origin: createOrigin(),
  };
}

const state = createSyncState();

function activeStore(): PreferencesStore {
  return state.store ?? getDefaultStore();
}

export function attachPreferencesStore(
  store: PreferencesStore,
  pluginId: string,
  write: Write,
): void {
  state.write = write;
  state.store = store;
  state.pluginId = pluginId;
}

function mirrorStorageKey(): string | null {
  return state.pluginId === null
    ? null
    : preferencesMirrorStorageKey(state.pluginId);
}

function logPrefix(): string {
  return state.pluginId === null ? "" : `${state.pluginId}: `;
}

function valueAtomFor<Key extends PreferenceKey>(
  key: Key,
): PrimitiveAtom<PreferenceValue<Key>> {
  let existing = state.valueAtoms.get(key);
  if (existing === undefined) {
    existing = atom<unknown>(getPreferenceDefault(key));
    state.valueAtoms.set(key, existing);
  }
  return existing as PrimitiveAtom<PreferenceValue<Key>>;
}

export function preferenceValueAtom<Key extends PreferenceKey>(
  key: Key,
): PrimitiveAtom<PreferenceValue<Key>> {
  return valueAtomFor(key);
}

export function preferencesReadyAtom(): PrimitiveAtom<boolean> {
  return state.readyAtom;
}

function readMirror(storage: Storage | null): Partial<PreferenceValues> | null {
  const storageKey = mirrorStorageKey();
  if (storage === null || storageKey === null) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const values: Partial<PreferenceValues> = {};
  for (const key of PREFERENCE_KEYS) {
    const candidate = (parsed as Record<string, unknown>)[key];
    if (candidate === undefined) continue;
    const result = parseStoredPreferenceValue(key, candidate);
    if (result.success) {
      (values as Record<PreferenceKey, unknown>)[key] = result.value;
    }
  }
  return values;
}

function writeMirror(storage: Storage | null): void {
  const storageKey = mirrorStorageKey();
  if (storage === null || storageKey === null) return;
  const store = activeStore();
  const snapshot: Record<string, unknown> = {};
  for (const key of PREFERENCE_KEYS) {
    snapshot[key] = store.get(valueAtomFor(key));
  }
  try {
    storage.setItem(storageKey, JSON.stringify(snapshot));
  } catch {
    return;
  }
}

let mirrorStorageOverride: Storage | null | undefined;

function mirrorStorage(): Storage | null {
  if (mirrorStorageOverride !== undefined) return mirrorStorageOverride;
  try {
    return typeof window === "undefined" ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

export function setPreferencesMirrorStorageForTest(
  storage: Storage | null | undefined,
): void {
  mirrorStorageOverride = storage;
}

function applyValues(values: Partial<PreferenceValues>): void {
  const store = activeStore();
  for (const key of PREFERENCE_KEYS) {
    const value = values[key];
    if (value === undefined) continue;
    if (state.pendingWrites.has(key)) continue;
    const atom = valueAtomFor(key);
    const current = store.get(atom);
    if (
      Array.isArray(current) &&
      Array.isArray(value) &&
      current.length === value.length &&
      current.every((item, i) => item === value[i])
    )
      continue;
    store.set(atom, value);
  }
}

export function hydratePreferencesFromMirror(): boolean {
  const mirrored = readMirror(mirrorStorage());
  if (mirrored === null) return false;
  applyValues(mirrored);
  return true;
}

export function hydratePreferences(values: PreferenceValues): void {
  applyValues(values);
  writeMirror(mirrorStorage());
  activeStore().set(state.readyAtom, true);
}

export function applyRemotePreferenceSignal(payload: unknown): void {
  const parsed = preferencesChangedSignalSchema.safeParse(payload);
  if (!parsed.success) return;
  const { key, value, origin } = parsed.data;
  if (origin === state.origin) return;
  const result = parseStoredPreferenceValue(key, value);
  if (!result.success) return;
  applyValues({ [key]: result.value } as Partial<PreferenceValues>);
  writeMirror(mirrorStorage());
}

function flushWrite(key: PreferenceKey): void {
  const pending = state.pendingWrites.get(key);
  if (pending === undefined) return;
  pending.timer = null;
  if (pending.inFlight) return;
  const write = state.write;
  if (write === null) {
    state.pendingWrites.delete(key);
    return;
  }
  pending.inFlight = true;
  const value = pending.value;
  void write({ key, value, origin: state.origin })
    .catch((error: unknown) => {
      console.warn(
        `${logPrefix()}saving preference ${key} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    })
    .finally(() => {
      const current = state.pendingWrites.get(key);
      if (current !== pending) return;
      current.inFlight = false;
      if (current.timer !== null) return;
      if (!Object.is(current.value, value)) {
        flushWrite(key);
        return;
      }
      state.pendingWrites.delete(key);
    });
}

export function schedulePreferenceWrite(
  key: PreferenceKey,
  value: unknown,
): void {
  writeMirror(mirrorStorage());
  let pending = state.pendingWrites.get(key);
  if (pending === undefined) {
    pending = { timer: null, inFlight: false, value };
    state.pendingWrites.set(key, pending);
  }
  pending.value = value;
  if (pending.timer !== null) clearTimeout(pending.timer);
  pending.timer = setTimeout(() => flushWrite(key), WRITE_DEBOUNCE_MS);
}

export async function flushPreferenceWritesForTest(): Promise<void> {
  for (const [key, pending] of [...state.pendingWrites]) {
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      flushWrite(key);
    }
  }
  await Promise.resolve();
  await Promise.resolve();
}

export function resetPreferencesSyncForTest(): void {
  for (const pending of state.pendingWrites.values()) {
    if (pending.timer !== null) clearTimeout(pending.timer);
  }
  state.pendingWrites.clear();
  state.write = null;
  const store = activeStore();
  for (const key of PREFERENCE_KEYS) {
    store.set(valueAtomFor(key), getPreferenceDefault(key));
  }
  store.set(state.readyAtom, false);
  state.store = null;
  state.pluginId = null;
}
