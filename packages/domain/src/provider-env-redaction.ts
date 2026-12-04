const CREDENTIAL_ENV_NAME_PATTERN =
  /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|BEARER|COOKIE|AUTH(?!OR(?:$|_))|(?:^|_)PAT(?:$|_))/i;

export type ProviderEnvResolvedEntrySource =
  | "shell"
  | { plugin: string }
  | { core: "machine-git" | "machine-environment" | "project-environment" };

export type ProviderEnvResolvedEntryValue = string | { masked: true };

export interface ProviderEnvResolvedEntryLike {
  name: string;
  source: ProviderEnvResolvedEntrySource;
  value: ProviderEnvResolvedEntryValue;
  reason?: string;
}

export function isSensitiveProviderEnvName(name: string): boolean {
  return CREDENTIAL_ENV_NAME_PATTERN.test(name);
}

function isCoreProviderEnvSource(source: unknown): boolean {
  return typeof source === "object" && source !== null && "core" in source;
}

export function redactProviderEnvValue(
  name: string,
  source: ProviderEnvResolvedEntrySource,
  value: ProviderEnvResolvedEntryValue,
): ProviderEnvResolvedEntryValue {
  if (typeof value !== "string") {
    return value;
  }
  return isCoreProviderEnvSource(source) || isSensitiveProviderEnvName(name)
    ? { masked: true }
    : value;
}

export function redactProviderEnvEntries<
  T extends ProviderEnvResolvedEntryLike,
>(entries: readonly T[]): T[] {
  let changed = false;
  const next = entries.map((entry) => {
    const value = redactProviderEnvValue(entry.name, entry.source, entry.value);
    if (value === entry.value) {
      return entry;
    }
    changed = true;
    return { ...entry, value };
  });
  return changed ? next : [...entries];
}

export function redactUnknownProviderEnvEntries(
  entries: readonly unknown[],
): readonly unknown[] {
  let changed = false;
  const next = entries.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      return entry;
    }
    const candidate = entry as Record<string, unknown>;
    if (
      typeof candidate.name !== "string" ||
      typeof candidate.value !== "string"
    ) {
      return entry;
    }
    if (
      !isCoreProviderEnvSource(candidate.source) &&
      !isSensitiveProviderEnvName(candidate.name)
    ) {
      return entry;
    }
    changed = true;
    return { ...candidate, value: { masked: true } };
  });
  return changed ? next : entries;
}
