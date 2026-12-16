import { randomUUID } from "node:crypto";
import {
  GIT_PLUGIN_ID,
  aiServiceSelectionSchema,
  AI_TASKS,
  appKeybindingOverridesSchema,
  appSettingsSchema,
  defaultAiServiceSelections,
  defaultAppSettings,
  disabledProviderIdsSchema,
  pluginPackageJsonSchema,
  serverAccessOriginsSchema,
  type AiServiceSelection,
  type AiServiceSelections,
  type AiTask,
  type AppKeybindingOverrides,
  type AppSettings,
  type ServerAccessOrigin,
} from "@bb/domain";
import { eq, inArray } from "drizzle-orm";
import {
  prepareCachedQuery,
  type DbConnection,
  type DbQueryConnection,
} from "../connection.js";
import { appSettingsValues } from "../schema.js";
import {
  deepFreeze,
  sameStoredSettingRows,
  type StoredSettingRow,
} from "./stored-setting-rows.js";

const appSettingsKeySchema = appSettingsSchema.keyof();
const appSettingsKeys = appSettingsKeySchema.options;

const KEYBINDING_OVERRIDES_KEY = "keybindingOverrides";
const AI_SERVICE_SELECTIONS_KEY = "aiServiceSelections";
const SERVICE_PROVIDERS_KEY = "pluginServiceProviders";
const PLUGIN_SAFE_MODE_KEY = "pluginSafeMode";
const REQUIRE_SIGN_IN_KEY = "requireSignIn";
const DISABLED_PROVIDER_IDS_KEY = "disabledProviderIds";
const LEGACY_DIAGNOSTIC_EVENTS_KEY = "showUnhandledProviderEvents";
const APP_UPDATE_SEND_HOLD_KEY = "appUpdateSendHold";
const SKIPPED_APP_UPDATE_KEY = "skippedAppUpdate";
const AUTO_APP_UPDATE_KEY = "autoAppUpdate";
const SERVER_ID_KEY = "serverId";
const SERVER_ACCESS_ORIGINS_KEY = "serverAccessOrigins";
const SERVER_ID_PREFIX = "srv_";

function parseStoredValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function writeValue(
  db: DbQueryConnection,
  key: string,
  value: unknown,
  updatedAt: number,
): void {
  const text = JSON.stringify(value);
  db.insert(appSettingsValues)
    .values({ key, value: text, updatedAt })
    .onConflictDoUpdate({
      target: appSettingsValues.key,
      set: { value: text, updatedAt },
    })
    .run();
}

const prepareAppSettingsRows = (db: DbQueryConnection) =>
  db
    .select({ key: appSettingsValues.key, value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(
      inArray(appSettingsValues.key, [
        ...appSettingsKeys,
        LEGACY_DIAGNOSTIC_EVENTS_KEY,
      ]),
    )
    .orderBy(appSettingsValues.key)
    .prepare();

const parsedAppSettings = new WeakMap<
  DbConnection,
  { rows: StoredSettingRow[]; settings: AppSettings }
>();

export function getAppSettings(db: DbConnection): AppSettings {
  const rows = prepareCachedQuery(db, prepareAppSettingsRows).all();
  const cached = parsedAppSettings.get(db);
  if (cached !== undefined && sameStoredSettingRows(cached.rows, rows)) {
    return cached.settings;
  }
  const settings = deepFreeze(parseAppSettingsRows(rows));
  parsedAppSettings.set(db, { rows, settings });
  return settings;
}

function parseAppSettingsRows(rows: readonly StoredSettingRow[]): AppSettings {
  const values: Record<string, unknown> = { ...defaultAppSettings };
  const legacyDiagnosticEvents = rows.find(
    (row) => row.key === LEGACY_DIAGNOSTIC_EVENTS_KEY,
  );
  if (legacyDiagnosticEvents) {
    const parsed = appSettingsSchema.shape.showDiagnosticEvents.safeParse(
      parseStoredValue(legacyDiagnosticEvents.value),
    );
    if (parsed.success) values.showDiagnosticEvents = parsed.data;
  }

  for (const row of rows) {
    const key = appSettingsKeySchema.safeParse(row.key);
    if (!key.success) continue;
    const value = appSettingsSchema.shape[key.data].safeParse(
      parseStoredValue(row.value),
    );
    if (value.success) values[key.data] = value.data;
  }

  return appSettingsSchema.parse(values);
}

export function setAppSettings(db: DbConnection, settings: AppSettings): void {
  const updatedAt = Date.now();
  db.transaction((transaction) => {
    for (const key of appSettingsKeys) {
      writeValue(transaction, key, settings[key], updatedAt);
    }
    transaction
      .delete(appSettingsValues)
      .where(eq(appSettingsValues.key, LEGACY_DIAGNOSTIC_EVENTS_KEY))
      .run();
  });
}

const RETIRED_KEYBOARD_COMMAND_IDS: ReadonlyMap<string, string> = new Map([
  ["diff.toggle", `plugin:${GIT_PLUGIN_ID}/toggle-diff`],
]);

function overrideSlot(entry: unknown): string | null {
  if (
    typeof entry !== "object" ||
    entry === null ||
    !("command" in entry) ||
    typeof entry.command !== "string"
  ) {
    return null;
  }
  const platform =
    "platform" in entry && typeof entry.platform === "string"
      ? entry.platform
      : "all";
  return `${entry.command}:${platform}`;
}

function migrateRetiredKeyboardCommands(stored: unknown): unknown {
  if (!Array.isArray(stored)) return stored;
  const explicitSlots = new Set(stored.map(overrideSlot));
  return stored.flatMap((entry: unknown) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("command" in entry) ||
      typeof entry.command !== "string"
    ) {
      return [entry];
    }
    const replacement = RETIRED_KEYBOARD_COMMAND_IDS.get(entry.command);
    if (replacement === undefined) return [entry];
    const migrated = { ...entry, command: replacement };
    return explicitSlots.has(overrideSlot(migrated)) ? [] : [migrated];
  });
}

export function getAppKeybindingOverrides(
  db: DbConnection,
): AppKeybindingOverrides {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, KEYBINDING_OVERRIDES_KEY))
    .get();

  if (row === undefined) {
    return [];
  }
  return appKeybindingOverridesSchema.parse(
    migrateRetiredKeyboardCommands(parseStoredValue(row.value)),
  );
}

export function setAppKeybindingOverrides(
  db: DbConnection,
  overrides: AppKeybindingOverrides,
): void {
  writeValue(db, KEYBINDING_OVERRIDES_KEY, overrides, Date.now());
}

export function getAiServiceSelections(db: DbConnection): AiServiceSelections {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, AI_SERVICE_SELECTIONS_KEY))
    .get();
  const stored: unknown =
    row === undefined ? undefined : parseStoredValue(row.value);
  const selections: AiServiceSelections = { ...defaultAiServiceSelections };
  if (typeof stored !== "object" || stored === null) return selections;
  for (const task of AI_TASKS) {
    const parsed = aiServiceSelectionSchema.safeParse(
      Reflect.get(stored, task),
    );
    if (parsed.success) selections[task] = parsed.data;
  }
  return selections;
}

export function setAiServiceSelection(
  db: DbConnection,
  task: AiTask,
  selection: AiServiceSelection,
): AiServiceSelections {
  const selections = { ...getAiServiceSelections(db), [task]: selection };
  writeValue(db, AI_SERVICE_SELECTIONS_KEY, selections, Date.now());
  return selections;
}

export function getServiceProviders(
  db: DbConnection,
): ReadonlyMap<string, string> {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, SERVICE_PROVIDERS_KEY))
    .get();
  const choices = new Map<string, string>();
  const data = row && parseStoredValue(row.value);
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data))
      if (typeof value === "string" && value) choices.set(key, value);
  }
  return choices;
}

export function setServiceProvider(
  db: DbConnection,
  contractId: string,
  pluginId: string,
): void {
  const choices = new Map(getServiceProviders(db));
  choices.set(contractId, pluginId);
  writeValue(
    db,
    SERVICE_PROVIDERS_KEY,
    Object.fromEntries(choices),
    Date.now(),
  );
}

export function getPluginSafeMode(db: DbConnection): boolean {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, PLUGIN_SAFE_MODE_KEY))
    .get();
  return row !== undefined && parseStoredValue(row.value) === true;
}

export function setPluginSafeMode(db: DbConnection, enabled: boolean): void {
  writeValue(db, PLUGIN_SAFE_MODE_KEY, enabled, Date.now());
}

const prepareRequireSignInRow = (db: DbQueryConnection) =>
  db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, REQUIRE_SIGN_IN_KEY))
    .prepare();

export function getRequireSignIn(db: DbConnection): boolean {
  const row = prepareCachedQuery(db, prepareRequireSignInRow).get();
  return row !== undefined && parseStoredValue(row.value) === true;
}

export function setRequireSignIn(db: DbConnection, enabled: boolean): void {
  writeValue(db, REQUIRE_SIGN_IN_KEY, enabled, Date.now());
}

export function getOrCreateServerId(db: DbConnection): string {
  const candidate = `${SERVER_ID_PREFIX}${randomUUID().replaceAll("-", "")}`;
  db.insert(appSettingsValues)
    .values({
      key: SERVER_ID_KEY,
      value: JSON.stringify(candidate),
      updatedAt: Date.now(),
    })
    .onConflictDoNothing({ target: appSettingsValues.key })
    .run();
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, SERVER_ID_KEY))
    .get();
  const stored = row === undefined ? undefined : parseStoredValue(row.value);
  if (typeof stored !== "string" || !stored.startsWith(SERVER_ID_PREFIX)) {
    throw new Error("Stored server id is invalid");
  }
  return stored;
}

export function getDisabledProviderIds(db: DbConnection): string[] {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, DISABLED_PROVIDER_IDS_KEY))
    .get();
  const parsed = disabledProviderIdsSchema.safeParse(
    row === undefined ? [] : parseStoredValue(row.value),
  );
  return parsed.success ? parsed.data : [];
}

export function setDisabledProviderIds(
  db: DbConnection,
  providerIds: readonly string[],
): void {
  writeValue(db, DISABLED_PROVIDER_IDS_KEY, providerIds, Date.now());
}

const pluginProviderCatalogSchema =
  pluginPackageJsonSchema.shape.bb.shape.experimental_providers
    .unwrap()
    .element.omit({ kind: true })
    .array();

function pluginProviderCatalogKey(pluginId: string): string {
  return `pluginProviders:${pluginId}`;
}

export function getDisabledPluginProviderCatalog(
  db: DbConnection,
  pluginId: string,
): Array<{ id: string; displayName: string }> {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, pluginProviderCatalogKey(pluginId)))
    .get();
  const parsed = pluginProviderCatalogSchema.safeParse(
    row === undefined ? [] : parseStoredValue(row.value),
  );
  return parsed.success ? parsed.data : [];
}

export function setDisabledPluginProviderCatalog(
  db: DbConnection,
  pluginId: string,
  providers: Array<{ id: string; displayName: string }>,
): void {
  writeValue(db, pluginProviderCatalogKey(pluginId), providers, Date.now());
}

export function forgetPluginProviders(
  db: DbConnection,
  pluginId: string,
  providerIds: ReadonlySet<string>,
): void {
  const disabledProviderIds = getDisabledProviderIds(db);
  db.transaction((transaction) => {
    writeValue(
      transaction,
      DISABLED_PROVIDER_IDS_KEY,
      disabledProviderIds.filter((id) => !providerIds.has(id)),
      Date.now(),
    );
    transaction
      .delete(appSettingsValues)
      .where(eq(appSettingsValues.key, pluginProviderCatalogKey(pluginId)))
      .run();
  });
}

function pluginRecommendationKey(pluginId: string): string {
  return `pluginRecommendation:${pluginId}`;
}

export function getPluginRecommendationId(
  db: DbConnection,
  pluginId: string,
): string | null {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, pluginRecommendationKey(pluginId)))
    .get();
  const value = row === undefined ? undefined : parseStoredValue(row.value);
  return typeof value === "string" ? value : null;
}

export function setPluginRecommendationId(
  db: DbConnection,
  pluginId: string,
  recommendationId: string,
): void {
  writeValue(
    db,
    pluginRecommendationKey(pluginId),
    recommendationId,
    Date.now(),
  );
}

export function deletePluginRecommendationId(
  db: DbConnection,
  pluginId: string,
): void {
  db.delete(appSettingsValues)
    .where(eq(appSettingsValues.key, pluginRecommendationKey(pluginId)))
    .run();
}

export function isAppUpdateSendHoldSet(db: DbQueryConnection): boolean {
  return (
    db
      .select({ key: appSettingsValues.key })
      .from(appSettingsValues)
      .where(eq(appSettingsValues.key, APP_UPDATE_SEND_HOLD_KEY))
      .get() !== undefined
  );
}

export function setAppUpdateSendHold(
  db: DbQueryConnection,
  held: boolean,
): boolean {
  if (held) {
    writeValue(db, APP_UPDATE_SEND_HOLD_KEY, true, Date.now());
    return true;
  }
  return (
    db
      .delete(appSettingsValues)
      .where(eq(appSettingsValues.key, APP_UPDATE_SEND_HOLD_KEY))
      .run().changes > 0
  );
}

export function getSkippedAppUpdate(db: DbQueryConnection): string | null {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, SKIPPED_APP_UPDATE_KEY))
    .get();
  const value = row === undefined ? undefined : parseStoredValue(row.value);
  return typeof value === "string" ? value : null;
}

export function setSkippedAppUpdate(db: DbQueryConnection, key: string): void {
  writeValue(db, SKIPPED_APP_UPDATE_KEY, key, Date.now());
}

export function getAutoAppUpdate(db: DbQueryConnection): boolean {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, AUTO_APP_UPDATE_KEY))
    .get();
  return row !== undefined && parseStoredValue(row.value) === true;
}

export function setAutoAppUpdate(
  db: DbQueryConnection,
  enabled: boolean,
): void {
  writeValue(db, AUTO_APP_UPDATE_KEY, enabled, Date.now());
}

export function getServerAccessOrigins(db: DbConnection): ServerAccessOrigin[] {
  const row = db
    .select({ value: appSettingsValues.value })
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, SERVER_ACCESS_ORIGINS_KEY))
    .get();
  const parsed = serverAccessOriginsSchema.safeParse(
    row === undefined ? [] : parseStoredValue(row.value),
  );
  return parsed.success ? parsed.data : [];
}

export function setServerAccessOrigins(
  db: DbConnection,
  origins: readonly ServerAccessOrigin[],
): void {
  writeValue(db, SERVER_ACCESS_ORIGINS_KEY, origins, Date.now());
}
