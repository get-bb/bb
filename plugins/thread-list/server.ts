import { Cli, People, Preferences, Storage } from "@get-bb/plugin";
import {
  cliCommand,
  defineCli,
  CliError,
  definePlugin,
  type ServerContext,
} from "@get-bb/plugin/server";
import { Layout, LAYOUT_TAG } from "./shared/layout.js";
import {
  defaultPreferences,
  describePreference,
  getPreferenceDefault,
  isPreferenceKey,
  parsePreferenceValue,
  parseStoredPreferenceValue,
  PREFERENCE_KEYS,
  preferenceDefinitions,
  type PreferenceKey,
  type PreferenceValue,
  type PreferenceValues,
} from "./shared/preferences.js";

const PREFERENCE_KV_PREFIX = "preference:";
const MIGRATION_KV_KEY = "migration:ui-preferences:v1";

const inject = [Cli, People, Preferences, Storage] as const;
const provides = [Layout] as const;
type Server = ServerContext<typeof inject, typeof provides>;
function kvKey(key: PreferenceKey): string {
  return `${PREFERENCE_KV_PREFIX}${key}`;
}

function createPreferenceStore(ctx: Server) {
  /** The owner's layout keeps the keys it had before others could use a bb. */
  async function ownKey(key: PreferenceKey): Promise<string> {
    const person = await ctx.people.me();
    return person === null || person.isOwner
      ? kvKey(key)
      : `person:${person.id}:${kvKey(key)}`;
  }
  async function changed(
    key: PreferenceKey,
    value: unknown,
    origin: string | null,
  ) {
    await layout.emit("changed", { key, value, origin });
    layout.refreshTags([LAYOUT_TAG]);
  }
  async function read<Key extends PreferenceKey>(
    key: Key,
  ): Promise<PreferenceValue<Key>> {
    const stored = await ctx.storage.kv.get<unknown>(await ownKey(key));
    if (stored === undefined) return getPreferenceDefault(key);
    const parsed = parseStoredPreferenceValue(key, stored);
    if (parsed.success) return parsed.value;
    ctx.log.warn(
      `stored preference ${key} is invalid (${parsed.message}); using the default`,
    );
    return getPreferenceDefault(key);
  }

  async function readAll(): Promise<PreferenceValues> {
    const values = defaultPreferences();
    await Promise.all(
      PREFERENCE_KEYS.map(async (key) => {
        (values as Record<PreferenceKey, unknown>)[key] = await read(key);
      }),
    );
    return values;
  }

  async function write<Key extends PreferenceKey>(
    key: Key,
    value: unknown,
    origin: string | null,
  ): Promise<PreferenceValue<Key>> {
    const parsed = parsePreferenceValue(key, value);
    if (!parsed.success) {
      throw new PreferenceValidationError(key, parsed.message);
    }
    await ctx.storage.kv.set(await ownKey(key), parsed.value);
    await changed(key, parsed.value, origin);
    return parsed.value;
  }

  async function reset<Key extends PreferenceKey>(
    key: Key,
  ): Promise<PreferenceValue<Key>> {
    await ctx.storage.kv.delete(await ownKey(key));
    const value = getPreferenceDefault(key);
    await changed(key, value, null);
    return value;
  }

  const layout = ctx.provide(Layout, {
    current: async () => ({ preferences: await readAll() }),
    async set({ key, value, origin }) {
      return { key, value: await write(key, value, origin ?? null) };
    },
    async reset({ key }) {
      return { key, value: await reset(key) };
    },
  });
  return { read, readAll, write, reset, layout };
}

export class PreferenceValidationError extends Error {
  constructor(
    readonly key: PreferenceKey,
    readonly detail: string,
  ) {
    super(`Invalid value for ${key}: ${detail}`);
    this.name = "PreferenceValidationError";
  }
}

async function migrateFromUiPreferences(ctx: Server): Promise<PreferenceKey[]> {
  const done = await ctx.storage.kv.get<boolean>(MIGRATION_KV_KEY);
  if (done === true) return [];
  const migrated: PreferenceKey[] = [];
  let entries: Record<string, { value: unknown } | undefined>;
  try {
    const response = await ctx.preferences.list();
    entries = response.preferences as Record<
      string,
      { value: unknown } | undefined
    >;
  } catch (error) {
    ctx.log.warn(
      `could not read bb's sidebar preferences to migrate them: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return migrated;
  }
  for (const key of PREFERENCE_KEYS) {
    const existing = await ctx.storage.kv.get<unknown>(kvKey(key));
    if (existing !== undefined) continue;
    const legacyKey = preferenceDefinitions[key].legacyKey;
    if (legacyKey === null) continue;
    const legacy = entries[legacyKey];
    if (legacy === undefined) continue;
    const parsed = parsePreferenceValue(key, legacy.value);
    if (!parsed.success) continue;
    if (
      JSON.stringify(parsed.value) === JSON.stringify(getPreferenceDefault(key))
    ) {
      continue;
    }
    await ctx.storage.kv.set(kvKey(key), parsed.value);
    migrated.push(key);
  }
  await ctx.storage.kv.set(MIGRATION_KV_KEY, true);
  return migrated;
}

function parseCliValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function requireCliPreferenceKey(raw: string): PreferenceKey {
  if (isPreferenceKey(raw)) return raw;
  throw new CliError(`Unknown preference: ${raw}`, {
    code: "unknown_preference",
    hint: `Known preferences: ${PREFERENCE_KEYS.join(", ")}.`,
  });
}

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export default definePlugin({ inject, provides, apply: threadListPlugin });
async function threadListPlugin(ctx: Server) {
  const store = createPreferenceStore(ctx);
  ctx.cli.register(
    defineCli({
      name: ctx.pluginId,
      access: "everyone",
      summary:
        "Inspect and change the sidebar thread list's layout preferences",
      description:
        "Organization mode, sort, section order, hidden groups, and collapsed groups for bb's sidebar thread list. Values are JSON; a bare word is read as a string.",
      commands: {
        "prefs list": cliCommand({
          summary: "List every preference and its current value",
          options: { json: JSON_OPTION },
          async run(input) {
            const values = await store.readAll();
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(values) };
            }
            return {
              exitCode: 0,
              stdout: PREFERENCE_KEYS.map(
                (key) =>
                  `${key}\t${JSON.stringify(values[key])}\t${describePreference(key)}`,
              ).join("\n"),
            };
          },
        }),
        "prefs get": cliCommand({
          summary: "Print one preference",
          positionals: [
            { name: "key", description: "Preference name", required: true },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            const value = await store.read(key);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ key, value })
                : JSON.stringify(value),
            };
          },
        }),
        "prefs set": cliCommand({
          summary: "Set one preference",
          positionals: [
            { name: "key", description: "Preference name", required: true },
            {
              name: "value",
              description:
                'JSON value, e.g. \'"machine"\' or \'["pinned","threads"]\'',
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            try {
              const value = await store.write(
                key,
                parseCliValue(input.positionals.value),
                null,
              );
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ key, value })
                  : `${key} = ${JSON.stringify(value)}`,
              };
            } catch (error) {
              if (error instanceof PreferenceValidationError) {
                throw new CliError(error.message, {
                  code: "invalid_preference_value",
                  hint: describePreference(key),
                });
              }
              throw error;
            }
          },
        }),
        "prefs reset": cliCommand({
          summary: "Restore one preference to its default",
          positionals: [
            { name: "key", description: "Preference name", required: true },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const key = requireCliPreferenceKey(input.positionals.key);
            const value = await store.reset(key);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ key, value })
                : `${key} = ${JSON.stringify(value)}`,
            };
          },
        }),
      },
    }),
  );

  const migrated = await migrateFromUiPreferences(ctx);
  if (migrated.length > 0) {
    ctx.effect(() => store.layout.refreshTags([LAYOUT_TAG]));
    ctx.log.info(
      `migrated sidebar preferences from bb settings: ${migrated.join(", ")}`,
    );
  }
}
