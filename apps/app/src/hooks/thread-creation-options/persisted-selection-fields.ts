import { atom, useAtom, useStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { atomFamily } from "jotai-family";
import { useCallback } from "react";
import {
  sessionOptionSelectionsSchema,
  type PermissionMode,
  type ReasoningLevel,
  type ServiceTier,
  type SessionOptionSelections,
} from "@bb/domain";
import { createTabScopedStorage } from "@/lib/browser-storage";
import { getProjectScopedStorageKey } from "@/lib/project-scoped-storage";
import type { ThreadPromptField } from "./selection-state";

const MODEL_STORAGE_KEY = "bb.promptbox.model";
const SERVICE_TIER_STORAGE_KEY = "bb.promptbox.service-tier";
const REASONING_STORAGE_KEY = "bb.promptbox.reasoning";
const PERMISSION_MODE_STORAGE_KEY = "bb.promptbox.permission-mode";
const ENVIRONMENT_STORAGE_KEY = "bb.promptbox.environment";
const MACHINE_STORAGE_KEY = "bb.promptbox.machine";
const PROVIDER_STORAGE_KEY = "bb.promptbox.provider";
const SESSION_OPTIONS_STORAGE_KEY = "bb.promptbox.session-options";
const UNSENT_PICKS_STORAGE_KEY = "bb.promptbox.unsent-picks";
const PROVIDER_SELECTION_STORAGE_VERSION = "1";

export type StoredServiceTier = "" | ServiceTier;
export type StoredReasoningLevel = "" | ReasoningLevel;
export type StoredPermissionMode = "" | PermissionMode;

type StringSelectionSetter = (value: string) => void;
type StoredServiceTierSetter = (value: StoredServiceTier) => void;
type StoredReasoningLevelSetter = (value: StoredReasoningLevel) => void;
type StoredPermissionModeSetter = (value: StoredPermissionMode) => void;

interface PersistedStringSelectionField {
  setValue: StringSelectionSetter;
  value: string;
}

interface PersistedServiceTierSelectionField {
  setValue: StoredServiceTierSetter;
  value: StoredServiceTier;
}

interface PersistedReasoningLevelSelectionField {
  setValue: StoredReasoningLevelSetter;
  value: StoredReasoningLevel;
}

interface PersistedPermissionModeSelectionField {
  setValue: StoredPermissionModeSetter;
  value: StoredPermissionMode;
}

interface PromptBoxProviderModelReasoningPreference {
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel;
}

function isReasoningLevel(value: string): value is ReasoningLevel {
  return value !== "";
}

function isPermissionMode(value: string): value is PermissionMode {
  return value === "accept-edits" || value === "auto" || value === "full";
}

function isStoredReasoningLevel(value: string): value is StoredReasoningLevel {
  return value === "" || isReasoningLevel(value);
}

function isStoredPermissionMode(value: string): value is StoredPermissionMode {
  return value === "" || isPermissionMode(value);
}

const stringSelectionStorage = createTabScopedStorage<string>(
  {
    parse: (value, initialValue) => value ?? initialValue,
    serialize: (value) => value,
  },
  { persistInitialValue: true },
);

const providerIdAtom = atomWithStorage<string>(
  PROVIDER_STORAGE_KEY,
  "",
  stringSelectionStorage,
  { getOnInit: true },
);
const UNSENT_PICK_FIELDS = [
  "selectedProviderId",
  "selectedModel",
  "serviceTier",
  "reasoningLevel",
  "permissionMode",
] as const satisfies readonly ThreadPromptField[];
const NO_UNSENT_PICKS: ReadonlySet<ThreadPromptField> = new Set();

const unsentPicksAtom = atomWithStorage<ReadonlySet<ThreadPromptField>>(
  UNSENT_PICKS_STORAGE_KEY,
  NO_UNSENT_PICKS,
  createTabScopedStorage<ReadonlySet<ThreadPromptField>>(
    {
      parse: (value, initialValue) => {
        const stored = value?.split(",") ?? [];
        const fields = UNSENT_PICK_FIELDS.filter((field) =>
          stored.includes(field),
        );
        return fields.length === 0 ? initialValue : new Set(fields);
      },
      serialize: (value) => [...value].join(","),
    },
    { seedNewTabs: false },
  ),
  { getOnInit: true },
);
const emptyModelAtom = atom("");
const emptyServiceTierAtom = atom<StoredServiceTier>("");
const emptyReasoningLevelAtom = atom<StoredReasoningLevel>("");

function getProviderSelectionStorageKey(
  storageKey: string,
  providerId: string,
): string {
  return `${storageKey}-${encodeURIComponent(providerId.trim())}-${PROVIDER_SELECTION_STORAGE_VERSION}`;
}

const providerReasoningStorage = createTabScopedStorage<StoredReasoningLevel>(
  {
    parse: (value, initialValue) =>
      value !== null && isStoredReasoningLevel(value) ? value : initialValue,
    serialize: (value) => value,
  },
  { persistInitialValue: true },
);

const modelAtomFamily = atomFamily((providerId: string) =>
  atomWithStorage<string>(
    getProviderSelectionStorageKey(MODEL_STORAGE_KEY, providerId),
    "",
    stringSelectionStorage,
    { getOnInit: true },
  ),
);
const providerServiceTierStorage = createTabScopedStorage<StoredServiceTier>(
  {
    parse: (value, initialValue) => value ?? initialValue,
    serialize: (value) => value,
  },
  { persistInitialValue: true },
);
const serviceTierAtomFamily = atomFamily((providerId: string) =>
  atomWithStorage<StoredServiceTier>(
    getProviderSelectionStorageKey(SERVICE_TIER_STORAGE_KEY, providerId),
    "",
    providerServiceTierStorage,
    { getOnInit: true },
  ),
);
const reasoningLevelAtomFamily = atomFamily((providerId: string) =>
  atomWithStorage<StoredReasoningLevel>(
    getProviderSelectionStorageKey(REASONING_STORAGE_KEY, providerId),
    "",
    providerReasoningStorage,
    { getOnInit: true },
  ),
);
const NO_SESSION_OPTION_SELECTIONS: SessionOptionSelections = {};
const sessionOptionsStorage = createTabScopedStorage<SessionOptionSelections>(
  {
    parse: (value, initialValue) => {
      if (value === null) {
        return initialValue;
      }
      try {
        const parsed = sessionOptionSelectionsSchema.safeParse(
          JSON.parse(value),
        );
        return parsed.success ? parsed.data : initialValue;
      } catch {
        return initialValue;
      }
    },
    serialize: (value) => JSON.stringify(value),
  },
  { persistInitialValue: false },
);
const sessionOptionsAtomFamily = atomFamily((providerId: string) =>
  atomWithStorage<SessionOptionSelections>(
    getProviderSelectionStorageKey(SESSION_OPTIONS_STORAGE_KEY, providerId),
    NO_SESSION_OPTION_SELECTIONS,
    sessionOptionsStorage,
    { getOnInit: true },
  ),
);
const emptySessionOptionsAtom = atom<SessionOptionSelections>(
  NO_SESSION_OPTION_SELECTIONS,
);

export function usePromptBoxSessionOptionsPreference(providerId: string): {
  value: SessionOptionSelections;
  setValue: (value: SessionOptionSelections) => void;
} {
  const [value, setAtomValue] = useAtom(
    providerId ? sessionOptionsAtomFamily(providerId) : emptySessionOptionsAtom,
  );
  const setValue = useCallback(
    (nextValue: SessionOptionSelections) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}

const permissionModePreferenceStorage =
  createTabScopedStorage<StoredPermissionMode>(
    {
      parse: (storedValue, initialValue) => {
        if (storedValue === "workspace-write") {
          return "accept-edits";
        }
        return storedValue !== null && isStoredPermissionMode(storedValue)
          ? storedValue
          : initialValue;
      },
      serialize: (value) => value,
    },
    { persistInitialValue: true },
  );

const permissionModeAtom = atomWithStorage<StoredPermissionMode>(
  PERMISSION_MODE_STORAGE_KEY,
  "",
  permissionModePreferenceStorage,
  { getOnInit: true },
);
const environmentSelectionAtom = atomWithStorage<string>(
  ENVIRONMENT_STORAGE_KEY,
  "",
  stringSelectionStorage,
  { getOnInit: true },
);
const projectEnvironmentSelectionAtomFamily = atomFamily((projectId: string) =>
  atomWithStorage<string>(
    getProjectScopedStorageKey(ENVIRONMENT_STORAGE_KEY, projectId),
    "",
    stringSelectionStorage,
    { getOnInit: true },
  ),
);

const machineSelectionAtomFamily = atomFamily((projectId: string) =>
  atomWithStorage<string>(
    getProjectScopedStorageKey(MACHINE_STORAGE_KEY, projectId),
    "",
    stringSelectionStorage,
    { getOnInit: true },
  ),
);

export function usePromptBoxMachinePreference(
  projectId: string,
): PersistedStringSelectionField {
  const [value, setAtomValue] = useAtom(machineSelectionAtomFamily(projectId));
  const setValue = useCallback(
    (nextValue: string) => setAtomValue(nextValue),
    [setAtomValue],
  );
  return { value, setValue };
}

export function usePromptBoxUnsentPicks(): {
  unsentPicks: ReadonlySet<ThreadPromptField>;
  addUnsentPicks: (fields: readonly ThreadPromptField[]) => void;
  clearUnsentPicks: () => void;
} {
  const [unsentPicks, setUnsentPicks] = useAtom(unsentPicksAtom);
  const addUnsentPicks = useCallback(
    (fields: readonly ThreadPromptField[]) =>
      setUnsentPicks((current) => new Set([...current, ...fields])),
    [setUnsentPicks],
  );
  const clearUnsentPicks = useCallback(
    () => setUnsentPicks(NO_UNSENT_PICKS),
    [setUnsentPicks],
  );
  return { unsentPicks, addUnsentPicks, clearUnsentPicks };
}

export function usePromptBoxProviderPreference(): PersistedStringSelectionField {
  const [value, setAtomValue] = useAtom(providerIdAtom);
  const setValue = useCallback(
    (nextValue: string) => setAtomValue(nextValue),
    [setAtomValue],
  );
  return { setValue, value };
}

export function usePromptBoxModelPreference(
  providerId: string,
): PersistedStringSelectionField {
  const selectionAtom = providerId
    ? modelAtomFamily(providerId)
    : emptyModelAtom;
  const [value, setAtomValue] = useAtom(selectionAtom);
  const setValue = useCallback(
    (nextValue: string) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}

export function usePromptBoxServiceTierPreference(
  providerId: string,
): PersistedServiceTierSelectionField {
  const selectionAtom = providerId
    ? serviceTierAtomFamily(providerId)
    : emptyServiceTierAtom;
  const [value, setAtomValue] = useAtom(selectionAtom);
  const setValue = useCallback(
    (nextValue: StoredServiceTier) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}

export function usePromptBoxReasoningLevelPreference(
  providerId: string,
): PersistedReasoningLevelSelectionField {
  const selectionAtom = providerId
    ? reasoningLevelAtomFamily(providerId)
    : emptyReasoningLevelAtom;
  const [value, setAtomValue] = useAtom(selectionAtom);
  const setValue = useCallback(
    (nextValue: StoredReasoningLevel) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}

export function useSetPromptBoxProviderModelReasoningPreference(): (
  preference: PromptBoxProviderModelReasoningPreference,
) => void {
  const store = useStore();
  return useCallback(
    ({ providerId, model, reasoningLevel }) => {
      if (providerId.length === 0) return;
      store.set(modelAtomFamily(providerId), model);
      store.set(reasoningLevelAtomFamily(providerId), reasoningLevel);
    },
    [store],
  );
}

export function usePromptBoxPermissionModePreference(): PersistedPermissionModeSelectionField {
  const [value, setAtomValue] = useAtom(permissionModeAtom);
  const setValue = useCallback(
    (nextValue: StoredPermissionMode) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}

export function usePromptBoxEnvironmentPreference(
  projectId?: string | null,
): PersistedStringSelectionField {
  const normalizedProjectId = projectId?.trim();
  const atom =
    normalizedProjectId && normalizedProjectId.length > 0
      ? projectEnvironmentSelectionAtomFamily(normalizedProjectId)
      : environmentSelectionAtom;
  const [value, setAtomValue] = useAtom(atom);
  const setValue = useCallback(
    (nextValue: string) => {
      setAtomValue(nextValue);
    },
    [setAtomValue],
  );
  return { setValue, value };
}
