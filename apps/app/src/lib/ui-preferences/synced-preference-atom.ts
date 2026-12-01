import {
  atom,
  type PrimitiveAtom,
  type SetStateAction,
  type WritableAtom,
} from "jotai";
import { atomWithLazy } from "jotai/utils";
import {
  getUiPreferenceDefault,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@bb/domain";
import {
  registerSyncedUiPreference,
  scheduleUiPreferenceWrite,
} from "./ui-preferences-sync";

export type SyncedPreferenceAtom<Key extends UiPreferenceKey> = WritableAtom<
  UiPreferenceValue<Key>,
  [SetStateAction<UiPreferenceValue<Key>>],
  void
>;

export interface LastKnownPreferenceStore<Value> {
  read(): Value | null;
  write(value: Value): void;
}

export interface LegacyPreferenceStore<Value> {
  read(): Value | null;
  clear(): void;
}

const knownAtoms = new Map<UiPreferenceKey, PrimitiveAtom<boolean>>();

export function syncedPreferenceKnownAtom(
  key: UiPreferenceKey,
): PrimitiveAtom<boolean> {
  const known = knownAtoms.get(key);
  if (known === undefined) {
    throw new Error(`UI preference ${key} has no synced atom`);
  }
  return known;
}

export function createSyncedPreferenceAtom<Key extends UiPreferenceKey>(
  key: Key,
  lastKnown?: LastKnownPreferenceStore<UiPreferenceValue<Key>>,
  legacy?: LegacyPreferenceStore<UiPreferenceValue<Key>>,
): SyncedPreferenceAtom<Key> {
  const storedAtom = atomWithLazy<UiPreferenceValue<Key>>(
    () => lastKnown?.read() ?? legacy?.read() ?? getUiPreferenceDefault(key),
  );
  const knownAtom = atomWithLazy(() => (lastKnown?.read() ?? null) !== null);
  knownAtoms.set(key, knownAtom);
  const valueAtom = lastKnown
    ? atom(
        (get) => get(storedAtom),
        (_get, set, value: UiPreferenceValue<Key>) => {
          set(storedAtom, value);
          lastKnown.write(value);
        },
      )
    : storedAtom;
  registerSyncedUiPreference(key, {
    valueAtom,
    knownAtom,
    ...(lastKnown === undefined ? {} : { lastKnown }),
    ...(legacy === undefined ? {} : { legacy }),
  });
  return atom(
    (get) => get(valueAtom),
    (get, set, update: SetStateAction<UiPreferenceValue<Key>>) => {
      const previous = get(valueAtom);
      set(valueAtom, typeof update === "function" ? update(previous) : update);
      scheduleUiPreferenceWrite(key, update);
    },
  );
}
