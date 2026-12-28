import { decisionEvents } from "../decision-events.js";
export { dispatchSerial } from "../local-events.js";
import {
  background,
  cli,
  legacy,
  logger,
  settings,
  storage,
  threads,
  hosts,
  environments,
  agents,
  providers,
  workspace,
  files,
  terminals,
  system,
  preferences,
  projects,
} from "../injection.js";
export { createContextRuntime } from "./context-runtime.js";
export { readTags } from "./read-tags.js";
export { bindBackground } from "../background.js";
export { createWatch } from "./stream-owner.js";
export { createProducts } from "./thread-service.js";
import type { ContractTagDeclarations } from "./rpc-tags.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { publishedSchema } from "./published-schema.js";
import {
  isNamespacedGlyph,
  isPluginOwnedIconPath,
  parseNamespacedGlyph,
} from "@bb/domain/plugin-icon";
import { RESERVED_BB_CLI_COMMANDS } from "@bb/domain/plugin-cli";
import {
  PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES,
  PLUGIN_INTERACTION_MAX_TIMEOUT_MS,
  PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
} from "@bb/domain/plugin-interaction-limits";
import { PROVIDER_FORK_VALUES } from "@bb/domain/provider-fork";
import {
  ACTIVE_TURN_DISPLAY_VALUES,
  DEFAULT_ACTIVE_TURN_DISPLAY,
} from "@bb/domain/active-turn-display";
import {
  COMPLETED_TURN_DISPLAY_VALUES,
  DEFAULT_COMPLETED_TURN_DISPLAY,
} from "@bb/domain/completed-turn-display";
import {
  jsonValueSchema,
  normalizeProviderNativeRoots,
  providerNativeRootsInputSchema,
  providerNativeRootsSchema,
  type ProviderNativeRoots,
} from "@bb/domain";
import { PLUGIN_CLI_OUTPUT_MAX_BYTES } from "../backend-contract.js";
import type {
  PluginBackground,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginRowPresentation,
  PluginAgentToolResult,
  PluginAiServiceDeclaration,
  PluginCliCommandInfo,
  PluginCliExecutionResult,
  PluginCliOutputLimitError,
  PluginCliRegistration,
  PluginEnvironmentProviderDeclaration,
  PluginHooks,
  PluginHookHandler,
  PluginHookName,
  PluginHttpAuthMode,
  PluginHttpRouteOptions,
  PluginInteractionRequest,
  PluginMentionProviderRegistration,
  PluginMentionTrigger,
  PluginMachineProviderDeclaration,
  ServerAccessProviderDeclaration,
  ServerAccessRouteKind,
  PluginProviderCapabilities,
  PluginProviderComposerAction,
  PluginProviderActiveTurnDisplay,
  PluginProviderCompletedTurnDisplay,
  PluginProviderDeclaration,
  ExperimentalPluginProviderEnvEntry,
  PluginProviderExtensionKindDeclaration,
  PluginProviderFallbackModel,
  PluginProviderModelCatalogScope,
  PluginProviderOptionDescriptor,
  PluginProviderPermissionMode,
  PluginProviderReasoningLevel,
  PluginProviderStrings,
  PluginSettingDescriptor,
  PluginSettingDescriptors,
  PluginSettingValue,
} from "../backend-contract.js";
import type { JsonValue } from "../json-value.js";
import type { PluginProviderPlacement } from "../server-bridge-contract.js";
import type {
  ExperimentalPluginRpcHandlerContext,
  PluginRpcError,
  PluginRpcMethodContract,
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "../rpc-contract.js";
import { sliceUtf16Head } from "@bb/text-utils";

/**
 * Shared registration policy for the real plugin host and the in-process fake.
 *
 * These rules decide whether `bb.*.register()` throws. The fake host must
 * accept and reject the same names, schemas, and caps as production so plugin
 * unit tests are not lying about load-time behavior.
 */

export { RESERVED_BB_CLI_COMMANDS };

export function pluginCliCollisionWarning(
  pluginId: string,
  commandName: string,
): string | null {
  if (!RESERVED_BB_CLI_COMMANDS.includes(commandName)) return null;
  return `CLI command "${commandName}" collides with core command "bb ${commandName}"; core keeps the short form. Use "bb plugin run ${pluginId}" to invoke this plugin.`;
}

/**
 * Built-in dynamic tool names plugins may not shadow. Maintained by hand —
 * kept in sync with the built-in tools in
 * apps/server/src/services/threads/thread-runtime-config.ts by
 * apps/server/test/services/plugins/plugin-agent-tools.test.ts.
 */
export const RESERVED_AGENT_TOOL_NAMES: readonly string[] = [
  "update_environment_directory",
  // The search and call tools an ACP bridge lists in place of deferred tools
  // (packages/provider-bridge-acp/src/bridge/deferred-tools.ts).
  "bb_search_tools",
  "bb_call_tool",
];

/** JSON values ≤256KB; larger writes are rejected with a clear error. */
export const KV_VALUE_MAX_BYTES = 256 * 1024;

const PLUGIN_HTTP_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

// Rpc method names become URL path segments.
const RPC_METHOD_PATTERN = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;

// Service/schedule names appear in status text and plugin_schedules rows.
const BACKGROUND_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

// CLI command names become `bb <name>` invocations.
const CLI_COMMAND_NAME_PATTERN = /^[a-z0-9-]+$/;

// Agent tool names are shown to (and called by) the model.
const AGENT_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;
export const PLUGIN_PROVIDER_ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
export const PLUGIN_PROVIDER_ENV_MAX_ENTRIES = 32;

const pluginProviderEnvEntrySchema = z
  .object({
    name: z.string().regex(PLUGIN_PROVIDER_ENV_NAME_PATTERN),
    value: z.union([
      z.string(),
      z.object({ serverPath: z.string().startsWith("/") }).strict(),
    ]),
    reason: z.string(),
    recordValue: z.boolean().optional(),
  })
  .strict();

const pluginProviderEnvEntriesSchema = z
  .array(pluginProviderEnvEntrySchema)
  .max(PLUGIN_PROVIDER_ENV_MAX_ENTRIES)
  .superRefine((entries, context) => {
    const names = new Set<string>();
    for (let index = 0; index < entries.length; index += 1) {
      const name = entries[index]?.name;
      if (name !== undefined && names.has(name)) {
        context.addIssue({
          code: "custom",
          path: [index, "name"],
          message: "must be unique within one resolver",
        });
      }
      if (name !== undefined) names.add(name);
    }
  });

export function validatePluginProviderEnvEntries(
  value: unknown,
): ExperimentalPluginProviderEnvEntry[] {
  const parsed = pluginProviderEnvEntriesSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `[${issue.path.join(".")}] ` : "";
    throw new Error(
      `provider environment contribution ${path}${issue?.message ?? "is invalid"}`,
    );
  }
  return parsed.data;
}

export const PLUGIN_MCP_SERVER_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/u;
export const PLUGIN_MCP_SERVERS_MAX = 16;
const PLUGIN_MCP_SERVER_HEADERS_MAX = 32;
const PLUGIN_MCP_SERVER_HEADER_VALUE_MAX_CHARS = 8192;
const HTTP_HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;
const HTTP_HEADER_VALUE_PATTERN = /^[\t\x20-\x7e\x80-\xff]*$/u;
// The machine's daemon proxy sets these on every request to a plugin route.
const PLUGIN_MCP_ROUTE_RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "host",
]);

const PLUGIN_AGENT_STATIC_INSTRUCTIONS_MAX_CHARS = 4096;
/** Status labels ride on every tool-call event and share one timeline row. */
export const PLUGIN_AGENT_STATUS_LABEL_MAX_CHARS = 80;
const PLUGIN_AGENT_SELECTION_MAX_IDS = 256;
export const PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS = 32_768;
const PLUGIN_AGENT_TOOL_PARAMETERS_MAX_BYTES = 128 * 1024;

// Mention provider ids prefix wire item ids ("<providerId>:<itemId>"), so
// ":" is excluded to keep the split unambiguous.
const MENTION_PROVIDER_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

// Agent provider ids are stable public identifiers: thread rows persist them
// and routes/pickers reference them. 2-64 chars, lowercase.
export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const PLUGIN_PROVIDER_BRIDGE_OPTIONS_MAX_BYTES = 64 * 1024;

// Settings keys become file names (secrets) and CLI arguments.
export const SETTING_KEY_PATTERN = /^[a-zA-Z0-9_-]+$/;

const settingsBaseFields = {
  label: z.string().min(1),
  description: z.string().min(1).optional(),
};

const stringSettingSchemaSchema = z.custom<StandardSchemaV1<string, string>>(
  (value) => isStandardSchema(value),
);
const booleanSettingSchemaSchema = z.custom<StandardSchemaV1<boolean, boolean>>(
  (value) => isStandardSchema(value),
);
const numberSettingSchemaSchema = z.custom<StandardSchemaV1<number, number>>(
  (value) => isStandardSchema(value),
);

const settingDescriptorSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("string"),
      ...settingsBaseFields,
      secret: z.literal(true).optional(),
      experimental_multiline: z.boolean().optional(),
      experimental_schema: stringSettingSchemaSchema.optional(),
      default: z.string().optional(),
    })
    .strict()
    // A secret is edited in a one-line password field and never echoed back,
    // so a multi-line secret has no rendering; refuse the pair at define time.
    .refine(
      (descriptor) =>
        !(
          descriptor.secret === true &&
          descriptor.experimental_multiline === true
        ),
      {
        message: "a secret setting cannot be experimental_multiline",
        path: ["experimental_multiline"],
      },
    ),
  z
    .object({
      type: z.literal("boolean"),
      ...settingsBaseFields,
      experimental_schema: booleanSettingSchemaSchema.optional(),
      default: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("number"),
      ...settingsBaseFields,
      experimental_schema: numberSettingSchemaSchema.optional(),
      default: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("select"),
      ...settingsBaseFields,
      options: z.array(z.string().min(1)).min(1),
      experimental_optionLabels: z
        .record(z.string().min(1), z.string().min(1))
        .optional(),
      experimental_schema: stringSettingSchemaSchema.optional(),
      default: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("project"),
      ...settingsBaseFields,
      experimental_schema: stringSettingSchemaSchema.optional(),
      default: z.string().optional(),
    })
    .strict(),
]);

/**
 * Validate freeform descriptors from plugin code and merge them into the
 * plugin's registered schema. Plugin source is not type-safe at runtime, so
 * both the production and fake hosts must enforce this boundary identically.
 */
export function registerSettingDescriptors(
  target: PluginSettingDescriptors,
  added: Record<string, unknown>,
): PluginSettingDescriptors {
  const validated: PluginSettingDescriptors = {};
  for (const [key, raw] of Object.entries(added)) {
    if (!SETTING_KEY_PATTERN.test(key)) {
      throw new Error(
        `invalid setting key "${key}" — use letters, digits, "-" and "_"`,
      );
    }
    if (key === "__proto__") {
      throw new Error(`setting key "${key}" is reserved`);
    }
    if (Object.hasOwn(target, key)) {
      throw new Error(`setting "${key}" is already defined`);
    }
    const parsed = settingDescriptorSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join(".") ?? "";
      throw new Error(
        `invalid descriptor for setting "${key}"${path ? ` (${path})` : ""}: ${issue?.message ?? "unknown error"}`,
      );
    }
    const descriptor = parsed.data;
    if (
      descriptor.type === "select" &&
      descriptor.default !== undefined &&
      !descriptor.options.includes(descriptor.default)
    ) {
      throw new Error(
        `default for setting "${key}" must be one of its options`,
      );
    }
    if (descriptor.type === "select") {
      const unknownLabel = Object.keys(
        descriptor.experimental_optionLabels ?? {},
      ).find((option) => !descriptor.options.includes(option));
      if (unknownLabel !== undefined) {
        throw new Error(
          `label for setting "${key}" names "${unknownLabel}", which is not one of its options`,
        );
      }
    }
    if (descriptor.default !== undefined) {
      const errors = validateSettingsUpdate(
        { [key]: descriptor },
        { [key]: descriptor.default },
      );
      if (errors.length > 0) {
        throw new Error(`invalid default for setting "${key}": ${errors[0]}`);
      }
    }
    validated[key] = descriptor;
  }
  Object.assign(target, validated);
  return validated;
}

function settingSchemaError<T extends string | number | boolean>(
  key: string,
  schema: StandardSchemaV1<T, T> | undefined,
  value: T,
): string | null {
  if (schema === undefined) return null;
  try {
    const result = schema["~standard"].validate(value);
    if (result instanceof Promise) {
      return `schema for setting "${key}" must validate synchronously`;
    }
    if (result.issues !== undefined) {
      return (
        result.issues[0]?.message ??
        `schema for setting "${key}" rejected the value`
      );
    }
    if (result.value !== value) {
      return `schema for setting "${key}" must not transform its value`;
    }
    return null;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `schema for setting "${key}" failed: ${detail}`;
  }
}

/** Validate a settings update. `null` means unset. */
export function validateSettingsUpdate(
  descriptors: PluginSettingDescriptors,
  values: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    const descriptor: PluginSettingDescriptor | undefined = Object.hasOwn(
      descriptors,
      key,
    )
      ? descriptors[key]
      : undefined;
    if (!descriptor) {
      errors.push(`unknown setting "${key}"`);
      continue;
    }
    if (value === null) continue;
    if (descriptor.type === "boolean") {
      if (typeof value !== "boolean") {
        errors.push(`setting "${key}" expects a boolean`);
        continue;
      }
      const validationError = settingSchemaError(
        key,
        descriptor.experimental_schema,
        value,
      );
      if (validationError !== null) {
        errors.push(validationError);
      }
      continue;
    }
    if (descriptor.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`setting "${key}" expects a finite number`);
        continue;
      }
      const validationError = settingSchemaError(
        key,
        descriptor.experimental_schema,
        value,
      );
      if (validationError !== null) {
        errors.push(validationError);
      }
      continue;
    }
    if (typeof value !== "string") {
      errors.push(`setting "${key}" expects a string`);
      continue;
    }
    if (descriptor.type === "select" && !descriptor.options.includes(value)) {
      errors.push(
        `setting "${key}" must be one of: ${descriptor.options.join(", ")}`,
      );
      continue;
    }
    const validationError = settingSchemaError(
      key,
      descriptor.experimental_schema,
      value,
    );
    if (validationError !== null) {
      errors.push(validationError);
    }
  }
  return errors;
}

/**
 * Replace stored values that a setting's schema no longer accepts with its
 * default, except for the settings named in `kept`.
 */
export function acceptedSettings<
  T extends Readonly<Record<string, PluginSettingValue | undefined>>,
>(
  descriptors: PluginSettingDescriptors,
  values: T,
  kept: readonly string[],
  onRejected: (error: string) => void = () => {},
): T {
  const accepted: Record<string, PluginSettingValue | undefined> = {
    ...values,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || kept.includes(key)) continue;
    const [error] = validateSettingsUpdate(descriptors, { [key]: value });
    if (error === undefined) continue;
    accepted[key] = descriptors[key]?.default;
    onRejected(error);
  }
  return accepted as T;
}

export function coerceStoredPluginSettingValue(
  descriptor: PluginSettingDescriptor,
  value: unknown,
): PluginSettingValue | undefined {
  let coerced = value;
  if (descriptor.type === "number" && typeof coerced === "string") {
    const legacyNumber = Number(coerced.trim());
    coerced =
      coerced.trim().length > 0 && Number.isFinite(legacyNumber)
        ? legacyNumber
        : undefined;
  }
  if (
    descriptor.type === "number" &&
    typeof coerced === "number" &&
    !Number.isFinite(coerced)
  ) {
    coerced = undefined;
  }
  const expected =
    descriptor.type === "boolean"
      ? "boolean"
      : descriptor.type === "number"
        ? "number"
        : "string";
  if (typeof coerced !== expected) coerced = undefined;
  if (
    descriptor.type === "select" &&
    typeof coerced === "string" &&
    !descriptor.options.includes(coerced)
  ) {
    coerced = undefined;
  }
  return (coerced as PluginSettingValue | undefined) ?? descriptor.default;
}

export const PLUGIN_MENTION_TRIGGER_VALUES = [
  "@",
  "#",
  "$",
  "!",
  "~",
] as const satisfies readonly PluginMentionTrigger[];

const DEFAULT_PLUGIN_MENTION_TRIGGERS = [
  "@",
] as const satisfies readonly PluginMentionTrigger[];

export function isPluginMentionTrigger(
  value: unknown,
): value is PluginMentionTrigger {
  return (
    typeof value === "string" &&
    (PLUGIN_MENTION_TRIGGER_VALUES as readonly string[]).includes(value)
  );
}

function normalizeMentionProviderTriggers(
  providerId: string,
  triggers: unknown,
): readonly PluginMentionTrigger[] {
  if (triggers === undefined) {
    return DEFAULT_PLUGIN_MENTION_TRIGGERS;
  }
  if (!Array.isArray(triggers)) {
    throw new Error(
      `mention provider "${providerId}" triggers must be an array`,
    );
  }
  if (triggers.length === 0) {
    throw new Error(
      `mention provider "${providerId}" triggers must include at least one trigger`,
    );
  }
  const seen = new Set<PluginMentionTrigger>();
  const normalized: PluginMentionTrigger[] = [];
  for (const trigger of triggers) {
    if (!isPluginMentionTrigger(trigger)) {
      throw new Error(
        `mention provider "${providerId}" trigger ${JSON.stringify(trigger)} is invalid; use one of ${PLUGIN_MENTION_TRIGGER_VALUES.join(" ")}`,
      );
    }
    if (seen.has(trigger)) {
      throw new Error(
        `mention provider "${providerId}" trigger ${JSON.stringify(trigger)} is duplicated`,
      );
    }
    seen.add(trigger);
    normalized.push(trigger);
  }
  return normalized;
}

export const PLUGIN_PROVIDER_DISPLAY_NAME_MAX_CHARS = 80;

export const PLUGIN_PROVIDER_PERMISSION_MODE_VALUES = [
  "accept-edits",
  "auto",
  "full",
] as const satisfies readonly PluginProviderPermissionMode[];

export const PLUGIN_PROVIDER_REASONING_LEVEL_VALUES = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "ultracode",
  "max",
  "ultra",
] as const satisfies readonly PluginProviderReasoningLevel[];

export const PLUGIN_PROVIDER_COMPOSER_ACTION_VALUES = [
  "plan",
  "goal",
] as const satisfies readonly PluginProviderComposerAction[];

/** Plugin-relative path rules shared by provider icon assets and bridge
 * entries — the manifest entry-path escape rules, minus the rootDir resolve
 * (the SDK has no rootDir): relative, no ".." segments, no backslashes. */
function validateProviderRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`provider ${label} must be a non-blank relative path`);
  }
  if (value.includes("\\")) {
    throw new Error(
      `provider ${label} must use "/" separators, got ${JSON.stringify(value)}`,
    );
  }
  if (value.startsWith("/")) {
    throw new Error(
      `provider ${label} must be relative, got ${JSON.stringify(value)}`,
    );
  }
  if (value.split("/").some((segment) => segment === "..")) {
    throw new Error(
      `provider ${label} must not escape the plugin directory, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function validateProviderLiteralArray<T extends string>(args: {
  providerId: string;
  field: string;
  value: unknown;
  allowed: readonly T[];
  requireNonEmpty: boolean;
}): readonly T[] {
  const { providerId, field, value, allowed, requireNonEmpty } = args;
  if (!Array.isArray(value)) {
    throw new Error(`provider "${providerId}" ${field} must be an array`);
  }
  if (requireNonEmpty && value.length === 0) {
    throw new Error(
      `provider "${providerId}" ${field} must include at least one entry`,
    );
  }
  const seen = new Set<T>();
  const normalized: T[] = [];
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      !(allowed as readonly string[]).includes(entry)
    ) {
      throw new Error(
        `provider "${providerId}" ${field} entry ${JSON.stringify(entry)} is invalid; use one of ${allowed.join(", ")}`,
      );
    }
    const literal = entry as T;
    if (seen.has(literal)) {
      throw new Error(
        `provider "${providerId}" ${field} entry ${JSON.stringify(entry)} is duplicated`,
      );
    }
    seen.add(literal);
    normalized.push(literal);
  }
  return Object.freeze(normalized);
}

function normalizeProviderBridgeOptions(
  providerId: string,
  value: Readonly<Record<string, JsonValue>>,
  label = "experimental_bridgeOptions",
): Readonly<Record<string, JsonValue>> {
  const active = new Set<object>();
  function visit(current: unknown, path: string): JsonValue {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return current;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(
          `provider "${providerId}" ${label}${path} must be finite JSON`,
        );
      }
      return current;
    }
    if (typeof current !== "object") {
      throw new Error(`provider "${providerId}" ${label}${path} must be JSON`);
    }
    if (active.has(current)) {
      throw new Error(
        `provider "${providerId}" experimental_bridgeOptions must not contain cycles`,
      );
    }
    active.add(current);
    try {
      if (Array.isArray(current)) {
        const normalized = current.map((entry, index) =>
          visit(entry, `${path}[${index}]`),
        );
        Object.freeze(normalized);
        return normalized;
      }
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(
          `provider "${providerId}" ${label}${path} must contain only plain JSON objects`,
        );
      }
      const normalized: Record<string, JsonValue> = Object.fromEntries(
        Object.entries(current).map(([key, entry]) => [
          key,
          visit(entry, `${path}.${key}`),
        ]),
      );
      Object.freeze(normalized);
      return normalized;
    } finally {
      active.delete(current);
    }
  }

  const normalized = visit(value, "");
  if (
    normalized === null ||
    Array.isArray(normalized) ||
    typeof normalized !== "object"
  ) {
    throw new Error(`provider "${providerId}" ${label} must be an object`);
  }
  if (
    Buffer.byteLength(JSON.stringify(normalized), "utf8") >
    PLUGIN_PROVIDER_BRIDGE_OPTIONS_MAX_BYTES
  ) {
    throw new Error(
      `provider "${providerId}" ${label} exceeds ${PLUGIN_PROVIDER_BRIDGE_OPTIONS_MAX_BYTES} bytes`,
    );
  }
  return normalized;
}

const PROVIDER_STRING_MAX_CHARS = 512;
const PROVIDER_EXTENSION_KIND_NAME_PATTERN = /^[a-z0-9-]+$/u;
const PROVIDER_EXTENSION_KINDS_MAX = 32;

function requireNonBlankString(args: {
  providerId: string;
  field: string;
  value: unknown;
}): string {
  const { providerId, field, value } = args;
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > PROVIDER_STRING_MAX_CHARS
  ) {
    throw new Error(
      `provider "${providerId}" ${field} must be a non-blank string of at most ${PROVIDER_STRING_MAX_CHARS} characters`,
    );
  }
  return value;
}

function validateProviderStrings(
  providerId: string,
  value: unknown,
): PluginProviderStrings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`provider "${providerId}" strings must be an object`);
  }
  const record: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  const required = (field: "signInHint" | "expiredHint" | "installUrl") =>
    requireNonBlankString({
      providerId,
      field: `strings.${field}`,
      value: record[field],
    });
  const optional = (field: "brandPrefix" | "planModeCopy") =>
    record[field] === undefined
      ? undefined
      : requireNonBlankString({
          providerId,
          field: `strings.${field}`,
          value: record[field],
        });
  let iconTint: PluginProviderStrings["iconTint"];
  if (record.iconTint !== undefined) {
    const tint = record.iconTint;
    if (typeof tint !== "object" || tint === null || Array.isArray(tint)) {
      throw new Error(
        `provider "${providerId}" strings.iconTint must be { light, dark }`,
      );
    }
    const tintRecord: Record<string, unknown> = Object.fromEntries(
      Object.entries(tint),
    );
    iconTint = Object.freeze({
      light: requireNonBlankString({
        providerId,
        field: "strings.iconTint.light",
        value: tintRecord.light,
      }),
      dark: requireNonBlankString({
        providerId,
        field: "strings.iconTint.dark",
        value: tintRecord.dark,
      }),
    });
  }
  const brandPrefix = optional("brandPrefix");
  const planModeCopy = optional("planModeCopy");
  return Object.freeze({
    signInHint: required("signInHint"),
    expiredHint: required("expiredHint"),
    installUrl: required("installUrl"),
    ...(brandPrefix === undefined ? {} : { brandPrefix }),
    ...(planModeCopy === undefined ? {} : { planModeCopy }),
    ...(iconTint === undefined ? {} : { iconTint }),
  });
}

function validateProviderOptionDescriptors(args: {
  providerId: string;
  field: string;
  value: unknown;
}): readonly PluginProviderOptionDescriptor[] {
  const { providerId, field, value } = args;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(
      `provider "${providerId}" ${field} must be a non-empty array of { id, label, description? }`,
    );
  }
  const seen = new Set<string>();
  const normalized = value.map(
    (entry, index): PluginProviderOptionDescriptor => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(
          `provider "${providerId}" ${field}[${index}] must be { id, label, description? }`,
        );
      }
      const record: Record<string, unknown> = Object.fromEntries(
        Object.entries(entry),
      );
      const id = requireNonBlankString({
        providerId,
        field: `${field}[${index}].id`,
        value: record.id,
      });
      if (seen.has(id)) {
        throw new Error(
          `provider "${providerId}" ${field} id ${JSON.stringify(id)} is duplicated`,
        );
      }
      seen.add(id);
      const label = requireNonBlankString({
        providerId,
        field: `${field}[${index}].label`,
        value: record.label,
      });
      const description =
        record.description === undefined
          ? undefined
          : requireNonBlankString({
              providerId,
              field: `${field}[${index}].description`,
              value: record.description,
            });
      const icon =
        record.experimental_icon === undefined
          ? undefined
          : requireNonBlankString({
              providerId,
              field: `${field}[${index}].experimental_icon`,
              value: record.experimental_icon,
            });
      if (
        icon !== undefined &&
        !isNamespacedGlyph(icon) &&
        /[/\\]/u.test(icon)
      ) {
        throw new Error(
          `provider "${providerId}" ${field}[${index}].experimental_icon must be a host glyph name ("Zap") or a declared icon ("<pluginId>/<name>")`,
        );
      }
      return Object.freeze({
        id,
        label,
        ...(description === undefined ? {} : { description }),
        ...(icon === undefined ? {} : { experimental_icon: icon }),
      });
    },
  );
  return Object.freeze(normalized);
}

function validateProviderExtensionKinds(
  providerId: string,
  value: unknown,
): Readonly<Record<string, PluginProviderExtensionKindDeclaration>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `provider "${providerId}" extensionKinds must be an object keyed by kind name`,
    );
  }
  const entries = Object.entries(value);
  if (entries.length > PROVIDER_EXTENSION_KINDS_MAX) {
    throw new Error(
      `provider "${providerId}" extensionKinds declares more than ${PROVIDER_EXTENSION_KINDS_MAX} kinds`,
    );
  }
  const normalized: Record<string, PluginProviderExtensionKindDeclaration> = {};
  for (const [name, declaration] of entries) {
    if (!PROVIDER_EXTENSION_KIND_NAME_PATTERN.test(name)) {
      throw new Error(
        `provider "${providerId}" extensionKinds name ${JSON.stringify(name)} must match ${PROVIDER_EXTENSION_KIND_NAME_PATTERN}`,
      );
    }
    if (
      typeof declaration !== "object" ||
      declaration === null ||
      Array.isArray(declaration)
    ) {
      throw new Error(
        `provider "${providerId}" extensionKinds.${name} must be { item?, state? }`,
      );
    }
    const item = Reflect.get(declaration, "item");
    const state = Reflect.get(declaration, "state");
    if (item === undefined && state === undefined) {
      throw new Error(
        `provider "${providerId}" extensionKinds.${name} must declare an item schema, a state schema, or both`,
      );
    }
    if (item !== undefined && !isStandardSchema(item)) {
      throw new Error(
        `provider "${providerId}" extensionKinds.${name}.item must be a Standard Schema v1 validator`,
      );
    }
    if (state !== undefined && !isStandardSchema(state)) {
      throw new Error(
        `provider "${providerId}" extensionKinds.${name}.state must be a Standard Schema v1 validator`,
      );
    }
    normalized[name] = Object.freeze({
      ...(item === undefined ? {} : { item }),
      ...(state === undefined ? {} : { state }),
    });
  }
  return Object.freeze(normalized);
}

const PROVIDER_FALLBACK_MODELS_MAX = 64;
const PROVIDER_ENV_PASSTHROUGH_MAX = 32;
const PROVIDER_ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/u;

function validateProviderEnvPassthrough(
  providerId: string,
  value: unknown,
): readonly string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `provider "${providerId}" env must be { passthrough: [...] }`,
    );
  }
  const passthrough = Reflect.get(value, "passthrough");
  if (!Array.isArray(passthrough)) {
    throw new Error(
      `provider "${providerId}" env.passthrough must be an array of variable names`,
    );
  }
  if (passthrough.length > PROVIDER_ENV_PASSTHROUGH_MAX) {
    throw new Error(
      `provider "${providerId}" env.passthrough names more than ${PROVIDER_ENV_PASSTHROUGH_MAX} variables`,
    );
  }
  const seen = new Set<string>();
  for (const name of passthrough) {
    if (typeof name !== "string" || !PROVIDER_ENV_NAME_PATTERN.test(name)) {
      throw new Error(
        `provider "${providerId}" env.passthrough entries must match ${PROVIDER_ENV_NAME_PATTERN}`,
      );
    }
    if (seen.has(name)) {
      throw new Error(
        `provider "${providerId}" env.passthrough repeats ${JSON.stringify(name)}`,
      );
    }
    seen.add(name);
  }
  return Object.freeze([...seen]);
}

/**
 * A provider's own skill or command roots: the declaration's input form
 * (paths or paths with options) checked and normalized with the domain's own
 * schemas, so this boundary and the wire schema the daemon parses accept
 * exactly the same roots. Relative paths without dot segments, unique per
 * side, at most 32 per side; `ancestors` only on `project`; a name prefix is
 * a plugin-name-like token ending in ':'.
 */
function validateProviderNativeRoots(
  providerId: string,
  field: "experimental_nativeSkillRoots" | "experimental_nativeCommandRoots",
  value: unknown,
): ProviderNativeRoots {
  const input = providerNativeRootsInputSchema.safeParse(value);
  if (!input.success) {
    const issue = input.error.issues[0];
    const where = issue?.path.length ? `.${issue.path.join(".")}` : "";
    throw new Error(
      `provider "${providerId}" ${field}${where} ${issue?.message ?? "is invalid"}`,
    );
  }
  const normalized = normalizeProviderNativeRoots(input.data);
  const wire = providerNativeRootsSchema.safeParse(normalized);
  if (!wire.success) {
    const issue = wire.error.issues[0];
    const where = issue?.path.length ? `.${issue.path.join(".")}` : "";
    throw new Error(
      `provider "${providerId}" ${field}${where} ${issue?.message ?? "is invalid"}`,
    );
  }
  return Object.freeze({
    user: Object.freeze(wire.data.user.map((root) => Object.freeze(root))),
    project: Object.freeze(
      wire.data.project.map((root) => Object.freeze(root)),
    ),
  }) as ProviderNativeRoots;
}

const PROVIDER_MODEL_CATALOG_SCOPES = [
  "host",
  "workspace",
] as const satisfies readonly PluginProviderModelCatalogScope[];

/**
 * How far one `model/list` answer travels. Absent means `"workspace"`: a
 * bridge bb knows nothing about may read the workspace path, and probing per
 * workspace is the answer that can only cost a redundant probe.
 */
function validateProviderModelCatalogScope(
  providerId: string,
  value: unknown,
): PluginProviderModelCatalogScope {
  if (value === undefined) {
    return "workspace";
  }
  if (
    typeof value !== "string" ||
    !(PROVIDER_MODEL_CATALOG_SCOPES as readonly string[]).includes(value)
  ) {
    throw new Error(
      `provider "${providerId}" models.scope must be one of ${PROVIDER_MODEL_CATALOG_SCOPES.join(", ")}`,
    );
  }
  return value as PluginProviderModelCatalogScope;
}

const PROVIDER_ACTIVE_TURN_DISPLAYS =
  ACTIVE_TURN_DISPLAY_VALUES satisfies readonly PluginProviderActiveTurnDisplay[];

function validateProviderActiveTurnDisplay(
  providerId: string,
  value: unknown,
): PluginProviderActiveTurnDisplay {
  if (value === undefined) {
    return DEFAULT_ACTIVE_TURN_DISPLAY;
  }
  if (
    typeof value !== "string" ||
    !(PROVIDER_ACTIVE_TURN_DISPLAYS as readonly string[]).includes(value)
  ) {
    throw new Error(
      `provider "${providerId}" experimental_activeTurnDisplay must be one of ${PROVIDER_ACTIVE_TURN_DISPLAYS.join(", ")}`,
    );
  }
  return value as PluginProviderActiveTurnDisplay;
}

const PROVIDER_COMPLETED_TURN_DISPLAYS =
  COMPLETED_TURN_DISPLAY_VALUES satisfies readonly PluginProviderCompletedTurnDisplay[];

function validateProviderCompletedTurnDisplay(
  providerId: string,
  value: unknown,
): PluginProviderCompletedTurnDisplay {
  if (value === undefined) {
    return DEFAULT_COMPLETED_TURN_DISPLAY;
  }
  if (
    typeof value !== "string" ||
    !(PROVIDER_COMPLETED_TURN_DISPLAYS as readonly string[]).includes(value)
  ) {
    throw new Error(
      `provider "${providerId}" completedTurnDisplay must be one of ${PROVIDER_COMPLETED_TURN_DISPLAYS.join(", ")}`,
    );
  }
  return value as PluginProviderCompletedTurnDisplay;
}

/**
 * Returns undefined when the declaration carries `models` for a
 * reason other than a fallback list — `scope` alone is a valid declaration.
 */
function validateProviderFallbackModels(
  providerId: string,
  value: unknown,
): readonly PluginProviderFallbackModel[] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`provider "${providerId}" models must be an object`);
  }
  const fallback = Reflect.get(value, "fallback");
  if (fallback === undefined) {
    return undefined;
  }
  if (!Array.isArray(fallback)) {
    throw new Error(
      `provider "${providerId}" models.fallback must be an array`,
    );
  }
  if (fallback.length > PROVIDER_FALLBACK_MODELS_MAX) {
    throw new Error(
      `provider "${providerId}" models.fallback lists more than ${PROVIDER_FALLBACK_MODELS_MAX} models`,
    );
  }
  const seen = new Set<string>();
  let defaults = 0;
  const normalized = fallback.map(
    (entry, index): PluginProviderFallbackModel => {
      const field = `models.fallback[${index}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(`provider "${providerId}" ${field} must be an object`);
      }
      const record: Record<string, unknown> = Object.fromEntries(
        Object.entries(entry),
      );
      const id = requireNonBlankString({
        providerId,
        field: `${field}.id`,
        value: record.id,
      });
      if (seen.has(id)) {
        throw new Error(
          `provider "${providerId}" models.fallback id ${JSON.stringify(id)} is duplicated`,
        );
      }
      seen.add(id);
      const displayName = requireNonBlankString({
        providerId,
        field: `${field}.displayName`,
        value: record.displayName,
      });
      const description = requireNonBlankString({
        providerId,
        field: `${field}.description`,
        value: record.description,
      });
      const efforts = record.supportedReasoningEfforts;
      if (!Array.isArray(efforts) || efforts.length === 0) {
        throw new Error(
          `provider "${providerId}" ${field}.supportedReasoningEfforts must be a non-empty array`,
        );
      }
      const levels = new Set<string>();
      const supportedReasoningEfforts = efforts.map(
        (
          effort,
          effortIndex,
        ): PluginProviderFallbackModel["supportedReasoningEfforts"][number] => {
          if (
            typeof effort !== "object" ||
            effort === null ||
            Array.isArray(effort)
          ) {
            throw new Error(
              `provider "${providerId}" ${field}.supportedReasoningEfforts[${effortIndex}] must be { reasoningEffort, description }`,
            );
          }
          const level = requireNonBlankString({
            providerId,
            field: `${field}.supportedReasoningEfforts[${effortIndex}].reasoningEffort`,
            value: Reflect.get(effort, "reasoningEffort"),
          });
          const label: unknown = Reflect.get(effort, "label");
          if (levels.has(level)) {
            throw new Error(
              `provider "${providerId}" ${field}.supportedReasoningEfforts repeats ${JSON.stringify(level)}`,
            );
          }
          levels.add(level);
          return Object.freeze({
            reasoningEffort: level,
            ...(label === undefined
              ? {}
              : {
                  label: requireNonBlankString({
                    providerId,
                    field: `${field}.supportedReasoningEfforts[${effortIndex}].label`,
                    value: label,
                  }),
                }),
            description: requireNonBlankString({
              providerId,
              field: `${field}.supportedReasoningEfforts[${effortIndex}].description`,
              value: Reflect.get(effort, "description"),
            }),
          });
        },
      );
      const defaultReasoningEffort = record.defaultReasoningEffort;
      if (
        typeof defaultReasoningEffort !== "string" ||
        !levels.has(defaultReasoningEffort)
      ) {
        throw new Error(
          `provider "${providerId}" ${field}.defaultReasoningEffort must be one of its supportedReasoningEfforts`,
        );
      }
      if (typeof record.isDefault !== "boolean") {
        throw new Error(
          `provider "${providerId}" ${field}.isDefault must be a boolean`,
        );
      }
      if (record.isDefault) defaults += 1;
      return Object.freeze({
        id,
        displayName,
        description,
        supportedReasoningEfforts: Object.freeze(supportedReasoningEfforts),
        defaultReasoningEffort,
        isDefault: record.isDefault,
      });
    },
  );
  if (normalized.length > 0 && defaults !== 1) {
    throw new Error(
      `provider "${providerId}" models.fallback must mark exactly one model isDefault (found ${defaults})`,
    );
  }
  return Object.freeze(normalized);
}

/**
 * A validated `bb.experimental_aiServices.register` declaration. Absent
 * functions are `null` so hosts never have to distinguish missing from
 * undefined.
 */
export interface NormalizedPluginAiService {
  readonly id: string;
  readonly displayName: string;
  readonly complete: NonNullable<PluginAiServiceDeclaration["complete"]> | null;
  readonly transcribe: NonNullable<
    PluginAiServiceDeclaration["transcribe"]
  > | null;
  readonly status: NonNullable<PluginAiServiceDeclaration["status"]> | null;
}

const RESERVED_AI_SERVICE_IDS: ReadonlySet<string> = new Set([
  "automatic",
  "off",
]);

function optionalAiServiceFunction<T>(
  id: string,
  name: string,
  value: T | undefined,
): T | null {
  if (value === undefined) return null;
  if (typeof value !== "function") {
    throw new Error(`AI service "${id}" ${name} must be a function`);
  }
  return value;
}

/**
 * Validate one `bb.experimental_aiServices.register` declaration the same
 * way in the production host and the fake host. Throws on the first problem;
 * returns a normalized, frozen copy carrying only contract fields.
 */
export function validatePluginAiServiceDeclaration(
  declaration: PluginAiServiceDeclaration,
): NormalizedPluginAiService {
  if (typeof declaration !== "object" || declaration === null) {
    throw new Error("AI service declaration must be an object");
  }
  const id = declaration.id;
  if (typeof id !== "string" || !PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      `invalid AI service id ${JSON.stringify(id)} — use 2-64 lowercase letters, digits, and "-", starting with a letter or digit`,
    );
  }
  if (RESERVED_AI_SERVICE_IDS.has(id)) {
    throw new Error(
      `AI service id "${id}" is reserved: bb uses "automatic" and "off" as selection modes. Choose another id.`,
    );
  }
  const displayName =
    typeof declaration.displayName === "string"
      ? declaration.displayName.trim()
      : "";
  if (displayName.length === 0 || displayName.length > 64) {
    throw new Error(`AI service "${id}" displayName must be 1-64 characters`);
  }
  const complete = optionalAiServiceFunction(
    id,
    "complete",
    declaration.complete,
  );
  const transcribe = optionalAiServiceFunction(
    id,
    "transcribe",
    declaration.transcribe,
  );
  const status = optionalAiServiceFunction(id, "status", declaration.status);
  if (complete === null && transcribe === null) {
    throw new Error(
      `AI service "${id}" must declare complete, transcribe, or both`,
    );
  }
  return Object.freeze({ id, displayName, complete, transcribe, status });
}

/** The collision a plugin's second registration of one AI-service id raises. */
export function aiServiceAlreadyRegisteredMessage(id: string): string {
  return `AI service "${id}" is already registered by this plugin.`;
}

/** The collision a second registration of a live provider id raises. */
export function providerAlreadyRegisteredMessage(id: string): string {
  return `Provider "${id}" is already registered; a plugin cannot shadow an existing provider.`;
}

/**
 * Validate one `bb.providers.register` declaration. Plugin
 * sources are untyped at runtime, so every field is checked; the production
 * host and the fake host both call this, so they accept and reject provider
 * declarations identically. Throws a descriptive error on the first problem;
 * returns a normalized, deeply frozen copy carrying only contract fields.
 */
/**
 * A declaration that has been through {@link validatePluginProviderDeclaration}.
 *
 * The validator fills the defaults it owns, so a consumer reads one explicit
 * value rather than re-deciding what an absent field means. Only the fields
 * the validator GUARANTEES are narrowed here; everything else keeps the
 * author-facing shape.
 */
export type NormalizedPluginProviderDeclaration = Omit<
  PluginProviderDeclaration,
  | "experimental_nativeSkillRoots"
  | "experimental_nativeCommandRoots"
  | "experimental_resolvesNativeRoots"
  | "internal_DO_NOT_USE_guidedSignIn"
  | "experimental_placement"
> & {
  readonly experimental_placement: PluginProviderPlacement;
  readonly experimental_nativeSkillRoots?: ProviderNativeRoots;
  readonly experimental_nativeCommandRoots?: ProviderNativeRoots;
  readonly experimental_resolvesNativeRoots: boolean;
  readonly internal_DO_NOT_USE_guidedSignIn: boolean;
  readonly completedTurnDisplay: PluginProviderCompletedTurnDisplay;
  readonly experimental_activeTurnDisplay: PluginProviderActiveTurnDisplay;
  readonly maintenance: {
    readonly health: boolean;
    readonly usage: boolean;
    readonly installation: boolean;
  };
  readonly models: {
    readonly fallback?: readonly PluginProviderFallbackModel[];
    readonly scope: PluginProviderModelCatalogScope;
  };
};

/**
 * Declaration fields SDK 0.4.16 renamed when they stabilized (S2). A plugin
 * built against an SDK before 0.4.16 still passes the old key; a validator
 * that reads only the new one would drop the field without a word, so the
 * old key is a registration error that names its replacement.
 */
const RENAMED_PROVIDER_DECLARATION_FIELDS: Readonly<Record<string, string>> =
  Object.freeze({
    experimental_family: "family",
    experimental_strings: "strings",
    experimental_serviceTiers: "serviceTiers",
    experimental_reasoningLevels: "reasoningLevels",
    experimental_extensionKinds: "extensionKinds",
    experimental_models: "models",
    experimental_env: "env",
    experimental_deriveProviderOptions: "deriveProviderOptions",
  });

/** The `capabilities.*` booleans SDK 0.4.16 moved into `maintenance`. */
const MOVED_PROVIDER_CAPABILITY_FIELDS: Readonly<Record<string, string>> =
  Object.freeze({
    experimental_providerHealth: "maintenance.health",
    experimental_providerUsage: "maintenance.usage",
    experimental_providerInstallation: "maintenance.installation",
  });

/**
 * The `experimental_` declaration keys {@link validatePluginProviderDeclaration}
 * still reads. Keep this in step with the reads below: a key listed here but
 * never read is the silent drop this check exists to prevent.
 */
const READ_EXPERIMENTAL_PROVIDER_DECLARATION_FIELDS: ReadonlySet<string> =
  new Set([
    "experimental_bridgeOptions",
    "experimental_visibility",
    "experimental_placement",
    "experimental_activeTurnDisplay",
    "experimental_serverBridge",
    "experimental_nativeSkillRoots",
    "experimental_nativeCommandRoots",
    "experimental_resolvesNativeRoots",
  ]);

const RENAMED_PROVIDER_FIELDS_SDK_VERSION = "0.4.16";

/**
 * Reject every `experimental_`-prefixed own key of `value` that the validator
 * does not read. A renamed or moved key gets a message that names the new
 * key; any other prefixed key is unknown. `scope` prefixes the key in the
 * message (`"capabilities."`) so the author can find it.
 */
function rejectStaleExperimentalFields(args: {
  providerId: string;
  value: object;
  scope: string;
  read: ReadonlySet<string>;
  renamed: Readonly<Record<string, string>>;
  verb: "renamed" | "moved";
}): void {
  for (const key of Object.keys(args.value)) {
    if (!key.startsWith("experimental_") || args.read.has(key)) {
      continue;
    }
    const replacement = Object.hasOwn(args.renamed, key)
      ? args.renamed[key]
      : undefined;
    const field = `${args.scope}${key}`;
    if (replacement === undefined) {
      throw new Error(
        `provider "${args.providerId}": unknown declaration field "${field}"`,
      );
    }
    throw new Error(
      `provider "${args.providerId}": "${field}" was ${args.verb} to "${replacement}" in SDK ${RENAMED_PROVIDER_FIELDS_SDK_VERSION}`,
    );
  }
}

export function validatePluginProviderDeclaration(
  declaration: PluginProviderDeclaration,
): NormalizedPluginProviderDeclaration {
  if (typeof declaration !== "object" || declaration === null) {
    throw new Error("provider declaration must be an object");
  }
  const id = declaration.id;
  if (typeof id !== "string" || !PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      `invalid provider id ${JSON.stringify(id)} — use 2-64 lowercase letters, digits, and "-", starting with a letter or digit`,
    );
  }
  // Before any other field: a plugin built against the pre-rename SDK gets
  // the rename message, not a follow-on error about the field it could not
  // set (an old `experimental_providerHealth: true` would otherwise fail the
  // `experimental_visibility` check for a `maintenance.health` it never saw).
  rejectStaleExperimentalFields({
    providerId: id,
    value: declaration,
    scope: "",
    read: READ_EXPERIMENTAL_PROVIDER_DECLARATION_FIELDS,
    renamed: RENAMED_PROVIDER_DECLARATION_FIELDS,
    verb: "renamed",
  });
  const family = declaration.family;
  if (
    family !== undefined &&
    (typeof family !== "string" || !PROVIDER_ID_PATTERN.test(family))
  ) {
    throw new Error(
      `provider "${id}" family must use the provider id grammar (2-64 lowercase letters, digits, and "-")`,
    );
  }
  const displayName =
    typeof declaration.displayName === "string"
      ? declaration.displayName.trim()
      : "";
  if (
    displayName.length === 0 ||
    displayName.length > PLUGIN_PROVIDER_DISPLAY_NAME_MAX_CHARS
  ) {
    throw new Error(
      `provider "${id}" displayName must be 1-${PLUGIN_PROVIDER_DISPLAY_NAME_MAX_CHARS} non-blank characters`,
    );
  }
  let icon: string | undefined;
  if (declaration.icon !== undefined) {
    if (
      typeof declaration.icon !== "string" ||
      declaration.icon.trim() === ""
    ) {
      throw new Error(
        `provider "${id}" icon must be a non-blank string — a named host glyph ("Zap"), a plugin-relative path ("./icons/agent.svg"), or a declared icon ("<pluginId>/<name>")`,
      );
    }
    // The `bb.branding.icon` forms plus one: a leading "./" means a
    // plugin-owned file and gets the escape rules; "<pluginId>/<name>" names
    // an entry of the plugin's `bb.branding.experimental_icons` map (the host
    // checks the plugin id and the name at registration, since only it holds
    // the manifest; `bb.branding.icon` itself refuses this form); anything
    // else names a host glyph. A path-shaped value that is neither would
    // otherwise be read as a glyph name that resolves to nothing.
    if (isPluginOwnedIconPath(declaration.icon)) {
      icon = validateProviderRelativePath(declaration.icon, `"${id}" icon`);
    } else if (isNamespacedGlyph(declaration.icon)) {
      icon = declaration.icon;
    } else if (/[/\\]/u.test(declaration.icon)) {
      throw new Error(
        `provider "${id}" icon looks like a path but does not start with "./" — use "./icons/agent.svg" for a plugin file, "<pluginId>/<name>" for a declared icon, or a bare host glyph name like "Zap"`,
      );
    } else {
      icon = declaration.icon;
    }
  }
  const capabilities = declaration.capabilities;
  if (typeof capabilities !== "object" || capabilities === null) {
    throw new Error(`provider "${id}" capabilities must be an object`);
  }
  rejectStaleExperimentalFields({
    providerId: id,
    value: capabilities,
    scope: "capabilities.",
    read: new Set(),
    renamed: MOVED_PROVIDER_CAPABILITY_FIELDS,
    verb: "moved",
  });
  // Maintenance support: an omitted object or key means the bridge does not
  // implement that request. Filled here once, then an explicit boolean
  // everywhere inside bb.
  const maintenance = declaration.maintenance ?? {};
  if (typeof maintenance !== "object" || maintenance === null) {
    throw new Error(`provider "${id}" maintenance must be an object`);
  }
  for (const key of ["health", "usage", "installation"] as const) {
    const value = maintenance[key];
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error(`provider "${id}" maintenance.${key} must be a boolean`);
    }
  }
  const normalizedMaintenance = Object.freeze({
    health: maintenance.health ?? false,
    usage: maintenance.usage ?? false,
    installation: maintenance.installation ?? false,
  });
  const booleanCapabilityFields = [
    "supportsServiceTier",
    "supportsNativeUserQuestion",
    "supportsManualCompaction",
    "supportsThreadArchive",
    "supportsThreadRename",
  ] as const;
  for (const field of booleanCapabilityFields) {
    if (typeof capabilities[field] !== "boolean") {
      throw new Error(
        `provider "${id}" capabilities.${field} must be a boolean`,
      );
    }
  }
  if (
    !(PROVIDER_FORK_VALUES as readonly string[]).includes(capabilities.fork)
  ) {
    throw new Error(
      `provider "${id}" capabilities.fork must be one of ${PROVIDER_FORK_VALUES.join(", ")}`,
    );
  }
  const normalizedCapabilities: PluginProviderCapabilities = Object.freeze({
    supportsServiceTier: capabilities.supportsServiceTier,
    supportsNativeUserQuestion: capabilities.supportsNativeUserQuestion,
    fork: capabilities.fork,
    supportsManualCompaction: capabilities.supportsManualCompaction,
    supportsThreadArchive: capabilities.supportsThreadArchive,
    supportsThreadRename: capabilities.supportsThreadRename,
    permissionModes: validateProviderLiteralArray({
      providerId: id,
      field: "capabilities.permissionModes",
      value: capabilities.permissionModes,
      allowed: PLUGIN_PROVIDER_PERMISSION_MODE_VALUES,
      requireNonEmpty: true,
    }),
    reasoningLevels: validateProviderLiteralArray({
      providerId: id,
      field: "capabilities.reasoningLevels",
      value: capabilities.reasoningLevels,
      allowed: PLUGIN_PROVIDER_REASONING_LEVEL_VALUES,
      requireNonEmpty: true,
    }),
  });
  const composerActions = validateProviderLiteralArray({
    providerId: id,
    field: "composerActions",
    value: declaration.composerActions,
    allowed: PLUGIN_PROVIDER_COMPOSER_ACTION_VALUES,
    requireNonEmpty: false,
  });
  const completedTurnDisplay = validateProviderCompletedTurnDisplay(
    id,
    declaration.completedTurnDisplay,
  );
  const activeTurnDisplay = validateProviderActiveTurnDisplay(
    id,
    declaration.experimental_activeTurnDisplay,
  );
  const bridgeOptions =
    declaration.experimental_bridgeOptions === undefined
      ? undefined
      : normalizeProviderBridgeOptions(
          id,
          declaration.experimental_bridgeOptions,
        );
  const placement = declaration.experimental_placement ?? "host";
  if (placement !== "host" && placement !== "server") {
    throw new Error(
      `provider "${id}" experimental_placement must be "host" or "server"`,
    );
  }
  const serverBridge = declaration.experimental_serverBridge;
  if (placement === "server" && typeof serverBridge !== "function") {
    throw new Error(
      `provider "${id}" experimental_placement "server" requires experimental_serverBridge, a function (host) => bridge`,
    );
  }
  if (placement === "host" && serverBridge !== undefined) {
    throw new Error(
      `provider "${id}" experimental_serverBridge requires experimental_placement "server"`,
    );
  }
  const visibility = declaration.experimental_visibility ?? "always";
  if (visibility !== "always" && visibility !== "installed") {
    throw new Error(
      `provider "${id}" experimental_visibility must be "always" or "installed"`,
    );
  }
  if (visibility === "installed" && !normalizedMaintenance.health) {
    throw new Error(
      `provider "${id}" experimental_visibility "installed" requires maintenance.health`,
    );
  }
  // Target-state declaration fields: validated and carried when present so
  // WS2a can project them, never silently dropped.
  const strings =
    declaration.strings === undefined
      ? undefined
      : validateProviderStrings(id, declaration.strings);
  const serviceTiers =
    declaration.serviceTiers === undefined
      ? undefined
      : validateProviderOptionDescriptors({
          providerId: id,
          field: "serviceTiers",
          value: declaration.serviceTiers,
        });
  const reasoningLevels =
    declaration.reasoningLevels === undefined
      ? undefined
      : validateProviderOptionDescriptors({
          providerId: id,
          field: "reasoningLevels",
          value: declaration.reasoningLevels,
        });
  const extensionKinds =
    declaration.extensionKinds === undefined
      ? undefined
      : validateProviderExtensionKinds(id, declaration.extensionKinds);
  const fallbackModels =
    declaration.models === undefined
      ? undefined
      : validateProviderFallbackModels(id, declaration.models);
  // Filled in at the boundary rather than left absent: every consumer reads
  // one value, and the default is a decision this validator owns.
  const modelCatalogScope = validateProviderModelCatalogScope(
    id,
    declaration.models?.scope,
  );
  const envPassthrough =
    declaration.env === undefined
      ? undefined
      : validateProviderEnvPassthrough(id, declaration.env);
  const nativeSkillRoots =
    declaration.experimental_nativeSkillRoots === undefined
      ? undefined
      : validateProviderNativeRoots(
          id,
          "experimental_nativeSkillRoots",
          declaration.experimental_nativeSkillRoots,
        );
  const nativeCommandRoots =
    declaration.experimental_nativeCommandRoots === undefined
      ? undefined
      : validateProviderNativeRoots(
          id,
          "experimental_nativeCommandRoots",
          declaration.experimental_nativeCommandRoots,
        );
  const resolvesNativeRoots = declaration.experimental_resolvesNativeRoots;
  if (
    resolvesNativeRoots !== undefined &&
    typeof resolvesNativeRoots !== "boolean"
  ) {
    throw new Error(
      `provider "${id}" experimental_resolvesNativeRoots must be a boolean`,
    );
  }
  const guidedSignIn = declaration.internal_DO_NOT_USE_guidedSignIn;
  if (guidedSignIn !== undefined && typeof guidedSignIn !== "boolean") {
    throw new Error(
      `provider "${id}" internal_DO_NOT_USE_guidedSignIn must be a boolean`,
    );
  }
  const deriveProviderOptions = declaration.deriveProviderOptions;
  if (
    deriveProviderOptions !== undefined &&
    typeof deriveProviderOptions !== "function"
  ) {
    throw new Error(
      `provider "${id}" deriveProviderOptions must be a function (context) => providerOptions`,
    );
  }
  return Object.freeze({
    id,
    displayName,
    ...(family === undefined ? {} : { family: family }),
    ...(icon === undefined ? {} : { icon }),
    ...(bridgeOptions === undefined
      ? {}
      : { experimental_bridgeOptions: bridgeOptions }),
    experimental_visibility: visibility,
    experimental_placement: placement,
    ...(serverBridge === undefined
      ? {}
      : { experimental_serverBridge: serverBridge }),
    maintenance: normalizedMaintenance,
    capabilities: normalizedCapabilities,
    composerActions,
    completedTurnDisplay,
    experimental_activeTurnDisplay: activeTurnDisplay,
    ...(strings === undefined ? {} : { strings: strings }),
    ...(serviceTiers === undefined ? {} : { serviceTiers: serviceTiers }),
    ...(reasoningLevels === undefined
      ? {}
      : { reasoningLevels: reasoningLevels }),
    ...(extensionKinds === undefined ? {} : { extensionKinds: extensionKinds }),
    models: Object.freeze({
      ...(fallbackModels === undefined ? {} : { fallback: fallbackModels }),
      scope: modelCatalogScope,
    }),
    ...(envPassthrough === undefined
      ? {}
      : { env: Object.freeze({ passthrough: envPassthrough }) }),
    ...(nativeSkillRoots === undefined
      ? {}
      : { experimental_nativeSkillRoots: nativeSkillRoots }),
    ...(nativeCommandRoots === undefined
      ? {}
      : { experimental_nativeCommandRoots: nativeCommandRoots }),
    experimental_resolvesNativeRoots: resolvesNativeRoots ?? false,
    internal_DO_NOT_USE_guidedSignIn: guidedSignIn ?? false,
    ...(deriveProviderOptions === undefined
      ? {}
      : { deriveProviderOptions: deriveProviderOptions }),
  });
}

/**
 * Run a declaration's `deriveProviderOptions` hook for one
 * command and validate its result as a bounded, plain-JSON object — the same
 * rules as `experimental_bridgeOptions`, because the result rides the same
 * wire slot. Shared by the real host and the fake so a hook that works in
 * tests works in production.
 */
export function deriveValidatedProviderOptions(args: {
  declaration: PluginProviderDeclaration;
  context: Parameters<
    NonNullable<PluginProviderDeclaration["deriveProviderOptions"]>
  >[0];
}): Readonly<Record<string, JsonValue>> {
  const hook = args.declaration.deriveProviderOptions;
  if (hook === undefined) return Object.freeze({});
  const result = hook(args.context);
  return normalizeProviderBridgeOptions(
    args.declaration.id,
    result,
    "deriveProviderOptions result",
  );
}

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if (typeof value !== "object" || value === null) return false;
  const standard = Reflect.get(value, "~standard");
  return (
    typeof standard === "object" &&
    standard !== null &&
    Reflect.get(standard, "version") === 1 &&
    typeof Reflect.get(standard, "vendor") === "string" &&
    typeof Reflect.get(standard, "validate") === "function"
  );
}

const rpcDescriptionSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .optional()
  .transform((value) => value ?? null);
const rpcPublicationOptionsSchema = z
  .object({
    experimental_discoverable: z.boolean().default(false),
    experimental_description: rpcDescriptionSchema,
  })
  .strict();

function readRpcMethodContract(
  method: string,
  value: unknown,
): PluginRpcMethodContract {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `rpc method "${method}" contract must provide input and output Standard Schemas`,
    );
  }
  const input = Reflect.get(value, "input");
  const output = Reflect.get(value, "output");
  if (!isStandardSchema(input)) {
    throw new Error(
      `rpc method "${method}" input must be a Standard Schema v1 validator`,
    );
  }
  if (!isStandardSchema(output)) {
    throw new Error(
      `rpc method "${method}" output must be a Standard Schema v1 validator`,
    );
  }
  const description = rpcDescriptionSchema.parse(
    Reflect.get(value, "experimental_description"),
  );
  const declarations: ContractTagDeclarations<unknown, unknown> = {};
  for (const name of ["tags", "keyTags", "invalidates"] as const) {
    const declaration = Reflect.get(value, name);
    if (declaration !== undefined) {
      if (typeof declaration !== "function")
        throw new Error(`rpc ${method} ${name} must be a function`);
      Reflect.set(declarations, name, declaration);
    }
  }
  return {
    input,
    output,
    ...declarations,
    ...(description === null ? {} : { experimental_description: description }),
  };
}

export function readRpcPublicationOptions(value: unknown) {
  return rpcPublicationOptionsSchema.parse(value ?? {});
}

export function publishRpcMethod(
  method: string,
  contract: PluginRpcMethodContract,
  options: ReturnType<typeof readRpcPublicationOptions>,
) {
  if (!options.experimental_discoverable) return null;
  try {
    return {
      method,
      registrationDescription: options.experimental_description,
      methodDescription: contract.experimental_description ?? null,
      inputSchema: publishedSchema(contract.input, "input"),
      outputSchema: publishedSchema(contract.output, "output"),
    };
  } catch (error) {
    throw new Error(
      `rpc method "${method}" cannot be published: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Duck-typed zod detection: plugin sources may carry their own zod copy,
 * so instanceof is useless — anything with safeParse is treated as zod. */
type ZodSchemaLike = {
  safeParse: z.ZodType["safeParse"];
  toJSONSchema?: z.ZodType["toJSONSchema"];
};

function isZodSchemaLike(value: unknown): value is ZodSchemaLike {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

function standardSchemaToJsonSchema(schema: StandardSchemaV1): unknown {
  if (isZodSchemaLike(schema)) {
    return zodSchemaToJsonSchema(schema);
  }
  const convertible = schema as { toJSONSchema?: unknown };
  if (typeof convertible.toJSONSchema === "function") {
    return (convertible.toJSONSchema as () => unknown)();
  }
  throw new Error("the validator exposes no JSON Schema conversion");
}

function zodSchemaToJsonSchema(schema: ZodSchemaLike): unknown {
  if (typeof schema.toJSONSchema === "function") {
    return schema.toJSONSchema({ io: "input" });
  }
  return z.toJSONSchema(schema as z.ZodType, { io: "input" });
}

const SINGLE_SCHEMA_KEYWORDS = [
  "additionalItems",
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
] as const;

const SCHEMA_ARRAY_KEYWORDS = [
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
] as const;

const SCHEMA_MAP_KEYWORDS = [
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
  "properties",
] as const;

function isJsonSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJsonPointerToken(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

function resolveLocalJsonSchemaReference(
  document: Record<string, unknown>,
  anchors: ReadonlyMap<string, Record<string, unknown>>,
  reference: string,
): unknown {
  if (!reference.startsWith("#")) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(1));
  } catch {
    return undefined;
  }
  if (pointer.length === 0) return document;
  if (!pointer.startsWith("/")) return anchors.get(pointer);

  let current: unknown = document;
  for (const encodedToken of pointer.slice(1).split("/")) {
    const token = decodeJsonPointerToken(encodedToken);
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return undefined;
      current = current[Number(token)];
      continue;
    }
    if (!isJsonSchemaObject(current) || !Object.hasOwn(current, token)) {
      return undefined;
    }
    current = current[token];
  }
  return current;
}

function forEachJsonSchemaChild(
  schema: Record<string, unknown>,
  visit: (child: unknown) => void,
): void {
  for (const keyword of SINGLE_SCHEMA_KEYWORDS) {
    const child = schema[keyword];
    if (Array.isArray(child)) {
      for (const entry of child) visit(entry);
    } else {
      visit(child);
    }
  }
  for (const keyword of SCHEMA_ARRAY_KEYWORDS) {
    const children = schema[keyword];
    if (!Array.isArray(children)) continue;
    for (const child of children) visit(child);
  }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const children = schema[keyword];
    if (!isJsonSchemaObject(children)) continue;
    for (const child of Object.values(children)) visit(child);
  }
  const dependencies = schema.dependencies;
  if (isJsonSchemaObject(dependencies)) {
    for (const dependency of Object.values(dependencies)) {
      if (!Array.isArray(dependency)) visit(dependency);
    }
  }
}

/**
 * Reject recursive local references before a tool schema reaches a provider.
 * Some providers reject the complete tool list when any one schema contains a
 * recursive `$ref`, so this is a shared production/fake-host boundary rule.
 */
function assertNoRecursiveJsonSchemaReferences(
  schema: unknown,
  subject: string,
): void {
  if (!isJsonSchemaObject(schema)) return;
  const document = schema;
  const anchors = new Map<string, Record<string, unknown>>();
  const indexed = new Set<object>();

  function indexAnchors(candidate: unknown): void {
    if (!isJsonSchemaObject(candidate) || indexed.has(candidate)) return;
    indexed.add(candidate);
    for (const keyword of ["$anchor", "$dynamicAnchor"] as const) {
      const anchor = candidate[keyword];
      if (typeof anchor === "string") anchors.set(anchor, candidate);
    }
    for (const keyword of ["$id", "id"] as const) {
      const id = candidate[keyword];
      if (typeof id === "string" && /^#[^/]+$/.test(id)) {
        anchors.set(id.slice(1), candidate);
      }
    }
    forEachJsonSchemaChild(candidate, indexAnchors);
  }

  indexAnchors(document);

  const visited = new Set<object>();
  const visiting = new Set<object>();

  function visit(
    candidate: unknown,
    viaReference?: { keyword: string; value: string },
  ): void {
    if (typeof candidate === "boolean" || !isJsonSchemaObject(candidate)) {
      return;
    }
    if (visiting.has(candidate)) {
      throw new Error(
        `${subject} contains recursive JSON Schema ${viaReference?.keyword ?? "$ref"} ${JSON.stringify(viaReference?.value ?? "#")}`,
      );
    }
    if (visited.has(candidate)) return;

    visiting.add(candidate);
    for (const keyword of ["$ref", "$recursiveRef", "$dynamicRef"] as const) {
      const reference = candidate[keyword];
      if (typeof reference === "string" && reference.startsWith("#")) {
        const target = resolveLocalJsonSchemaReference(
          document,
          anchors,
          reference,
        );
        if (target !== undefined) {
          visit(target, { keyword, value: reference });
        }
      }
    }
    forEachJsonSchemaChild(candidate, visit);

    visiting.delete(candidate);
    visited.add(candidate);
  }

  visit(schema);
}

/**
 * Registration fields SDK 0.4.16 renamed or folded away. A plugin compiled
 * against an older SDK still passes them, and dropping them silently would
 * change how its tool rows render, so each names its replacement.
 */
const RENAMED_AGENT_TOOL_FIELDS: ReadonlyMap<string, string> = new Map([
  [
    "experimental_presentation",
    '"experimental_presentation" was renamed to "presentation" in SDK 0.4.16',
  ],
  [
    "experimental_statusLabels",
    '"experimental_statusLabels" was folded into "presentation" (labels) in SDK 0.4.16',
  ],
]);

const KNOWN_AGENT_TOOL_FIELDS: ReadonlySet<string> = new Set([
  "experimental_alwaysListed",
]);

/**
 * Reject the fields a registration never reads. Renamed fields get the
 * message above; any other `experimental_` field is unknown (the same
 * rule configure() output follows in the plugin service). The production
 * host and the fake host both call this before parsing `presentation`, so
 * a registration built against an older SDK fails a plugin's own unit test
 * with the message bb would give it.
 */
function rejectStaleAgentToolFields(toolName: string, tool: object): void {
  const unknownKeys: string[] = [];
  for (const key of Object.keys(tool).sort()) {
    const renamed = RENAMED_AGENT_TOOL_FIELDS.get(key);
    if (renamed !== undefined) {
      throw new Error(`registerTool: ${renamed} (tool "${toolName}")`);
    }
    if (key.startsWith("experimental_") && !KNOWN_AGENT_TOOL_FIELDS.has(key)) {
      unknownKeys.push(key);
    }
  }
  if (unknownKeys.length > 0) {
    throw new Error(
      `registerTool: tool "${toolName}" contains unknown field${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}`,
    );
  }
}

/**
 * The declared shape of `presentation`, copied field by field so
 * a plugin's object cannot smuggle prototypes or extra markup into the
 * persisted row. Labels share the status-label length cap. The production
 * host and the fake host both call this, so a presentation that registers
 * in a plugin unit test registers in bb, and one bb rejects is rejected
 * with the same message.
 */
export function parsePluginRowPresentation(
  subject: string,
  value: unknown,
): PluginRowPresentation | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${subject} presentation must be an object`);
  }
  const declared = value as Record<string, unknown>;
  const presentation: PluginRowPresentation = {};
  if (declared.label !== undefined) {
    const label = declared.label;
    if (
      typeof label !== "object" ||
      label === null ||
      typeof (label as { pending?: unknown }).pending !== "string" ||
      typeof (label as { completed?: unknown }).completed !== "string"
    ) {
      throw new Error(
        `${subject} presentation.label must provide pending and completed strings`,
      );
    }
    const { pending, completed } = label as {
      pending: string;
      completed: string;
    };
    if (
      pending.trim().length === 0 ||
      completed.trim().length === 0 ||
      pending.length > PLUGIN_AGENT_STATUS_LABEL_MAX_CHARS ||
      completed.length > PLUGIN_AGENT_STATUS_LABEL_MAX_CHARS
    ) {
      throw new Error(
        `${subject} presentation.label strings must be non-empty and at most ${PLUGIN_AGENT_STATUS_LABEL_MAX_CHARS} characters`,
      );
    }
    presentation.label = { pending, completed };
  }
  if (declared.icon !== undefined) {
    const icon = declared.icon;
    if (
      typeof icon !== "object" ||
      icon === null ||
      typeof (icon as { glyph?: unknown }).glyph !== "string" ||
      (icon as { glyph: string }).glyph.trim().length === 0
    ) {
      throw new Error(`${subject} presentation.icon must be { glyph: string }`);
    }
    presentation.icon = { glyph: (icon as { glyph: string }).glyph };
  }
  if (declared.suppress !== undefined) {
    if (typeof declared.suppress !== "boolean") {
      throw new Error(`${subject} presentation.suppress must be a boolean`);
    }
    presentation.suppress = declared.suppress;
  }
  if (declared.tint !== undefined) {
    const tint = declared.tint;
    if (
      typeof tint !== "object" ||
      tint === null ||
      typeof (tint as { light?: unknown }).light !== "string" ||
      typeof (tint as { dark?: unknown }).dark !== "string"
    ) {
      throw new Error(
        `${subject} presentation.tint must provide light and dark strings`,
      );
    }
    presentation.tint = {
      light: (tint as { light: string }).light,
      dark: (tint as { dark: string }).dark,
    };
  }
  return presentation;
}

/** Compact issue summary from a (possibly foreign-instance) zod error. */
export function summarizeStandardIssues(
  issues: readonly StandardSchemaV1Issue[],
): string {
  if (issues.length === 0) return "invalid";
  return issues
    .map((issue) => {
      const segments =
        issue.path === undefined
          ? []
          : Array.isArray(issue.path)
            ? issue.path.map((segment) =>
                typeof segment === "object" && segment !== null
                  ? String(segment.key)
                  : String(segment),
              )
            : [String(issue.path)];
      const path = segments.length > 0 ? segments.join(".") : "(input)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function summarizeParseIssues(error: unknown): string {
  const issues = (
    error as { issues?: Array<{ path?: PropertyKey[]; message?: string }> }
  )?.issues;
  if (Array.isArray(issues) && issues.length > 0) {
    return issues
      .map((issue) => {
        const path =
          Array.isArray(issue.path) && issue.path.length > 0
            ? issue.path.join(".")
            : "(input)";
        return `${path}: ${issue.message ?? "invalid"}`;
      })
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

export function enforcePluginCliOutputLimit(
  result: Omit<PluginCliExecutionResult, "error">,
  jsonOutput: boolean,
): PluginCliExecutionResult {
  const stdoutBytes = Buffer.byteLength(result.stdout, "utf8");
  const stderrBytes = Buffer.byteLength(result.stderr, "utf8");
  const totalBytes = stdoutBytes + stderrBytes;
  if (totalBytes <= PLUGIN_CLI_OUTPUT_MAX_BYTES) return result;

  const error: PluginCliOutputLimitError = {
    code: "plugin_cli_output_too_large",
    message:
      `Plugin CLI output is ${totalBytes} bytes (${stdoutBytes} stdout + ${stderrBytes} stderr), ` +
      `exceeding the ${PLUGIN_CLI_OUTPUT_MAX_BYTES}-byte limit. Narrow the query, request a smaller page, or use a file/streaming command.`,
    maxBytes: PLUGIN_CLI_OUTPUT_MAX_BYTES,
    stdoutBytes,
    stderrBytes,
    totalBytes,
  };
  return jsonOutput
    ? {
        exitCode: 1,
        stdout: JSON.stringify({ ok: false, error }),
        stderr: "",
        error,
      }
    : { exitCode: 1, stdout: "", stderr: error.message, error };
}

/**
 * The result for a plugin CLI invocation the host could not complete: the
 * plugin is unknown, not running, registers no CLI, or its command threw.
 * Carries the same `{ ok: false, error: { code, message } }` envelope on
 * stdout under `--json` as core commands and `defineCli` usage errors.
 */
export function pluginCliFailureResult(
  failure: { code: string; message: string },
  jsonOutput: boolean,
): PluginCliExecutionResult {
  return enforcePluginCliOutputLimit(
    {
      exitCode: 1,
      stdout: jsonOutput
        ? `${JSON.stringify({ ok: false, error: failure }, null, 2)}\n`
        : "",
      stderr: failure.message,
    },
    jsonOutput,
  );
}

/**
 * Adopt the value a plugin HTTP route handler returned.
 *
 * Plugin handlers can run in a different realm (bundled fetch polyfills), so
 * a valid `Response` from a handler can fail
 * `instanceof Response` in the host (#1661). Both the real host and the fake
 * host accept a structurally valid Response from any realm and re-wrap it
 * into a this-realm `Response`, so Hono always consumes a native object and a
 * malformed return still fails at the invoke boundary with a pointed error.
 *
 * The body streams through: a foreign `body` stream is piped chunk by chunk
 * with cancellation forwarded to the source, so no full-size buffer is made.
 */
export function adoptHttpRouteResponse(value: unknown): Response {
  if (value instanceof Response) return value;
  if (!isResponseLike(value)) {
    throw new Error("http route handler must return a Response");
  }
  const status = value.status;
  const isNullBodyStatus =
    status === 101 || status === 204 || status === 205 || status === 304;
  const init: ResponseInit = {
    status,
    statusText: typeof value.statusText === "string" ? value.statusText : "",
    headers: new Headers(value.headers),
  };
  if (isNullBodyStatus || value.body === null) {
    return new Response(null, init);
  }
  return new Response(adoptBodyStream(value), init);
}

function adoptBodyStream(value: Response): ReadableStream<Uint8Array> {
  const source = value.body;
  if (!isReadableStreamLike(source)) {
    // No usable stream (for example a body already consumed by a proxy):
    // fall back to the buffered body so the route still returns its content.
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array(await value.arrayBuffer()));
        controller.close();
      },
    });
  }
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value: chunk } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

function isReadableStreamLike(
  value: unknown,
): value is ReadableStream<Uint8Array> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as ReadableStream).getReader === "function"
  );
}

function isResponseLike(value: unknown): value is Response {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<Response>;
  return (
    typeof candidate.status === "number" &&
    typeof candidate.headers === "object" &&
    candidate.headers !== null &&
    typeof candidate.arrayBuffer === "function" &&
    typeof candidate.clone === "function"
  );
}

/**
 * The one rule for a namespaced glyph (`"<pluginId>/<name>"`) wherever a
 * plugin may reference its own declared icons — a tool presentation at
 * `bb.agents.registerTool`, a provider icon at `bb.providers.register`, and a
 * row presentation at ingest: the plugin id must be the emitting plugin's
 * and the name must be in its `bb.branding.experimental_icons` map. The
 * server and the fake plugin host apply it from here, so a registration the
 * fake accepts is one the server accepts.
 *
 * Returns the reason a glyph is refused, always naming the glyph and the
 * plugin, or null when the glyph is acceptable. A host glyph (no `/`) is
 * never refused here: whether the client can draw it is the client's call.
 */
export function undeclaredIconProblem(
  pluginId: string,
  declaredIconNames: ReadonlySet<string>,
  glyph: string,
): string | null {
  const parsed = parseNamespacedGlyph(glyph);
  if (parsed === null) {
    return null;
  }
  if (parsed.pluginId !== pluginId || !declaredIconNames.has(parsed.name)) {
    return `"${glyph}" is not an icon declared by plugin "${pluginId}"`;
  }
  return null;
}

/** `bb.providers.register` refusal for an icon {@link undeclaredIconProblem} rejects. */
export function providerIconRefusalMessage(
  providerId: string,
  problem: string,
): string {
  return `provider "${providerId}" icon ${problem}`;
}

/**
 * `bb.providers.register` refusal for the provider icon or a service tier
 * icon {@link undeclaredIconProblem} rejects, or null when every icon is
 * acceptable.
 */
export function providerDeclarationIconRefusal(
  pluginId: string,
  declaredIconNames: ReadonlySet<string>,
  declaration: NormalizedPluginProviderDeclaration,
): string | null {
  const iconProblem =
    declaration.icon === undefined
      ? null
      : undeclaredIconProblem(pluginId, declaredIconNames, declaration.icon);
  if (iconProblem !== null) {
    return providerIconRefusalMessage(declaration.id, iconProblem);
  }
  for (const [index, tier] of (declaration.serviceTiers ?? []).entries()) {
    const tierProblem =
      tier.experimental_icon === undefined
        ? null
        : undeclaredIconProblem(
            pluginId,
            declaredIconNames,
            tier.experimental_icon,
          );
    if (tierProblem !== null) {
      return `provider "${declaration.id}" serviceTiers[${index}].experimental_icon ${tierProblem}`;
    }
  }
  return null;
}

/** `bb.agents.registerTool` refusal for a glyph {@link undeclaredIconProblem} rejects. */
function agentToolIconRefusalMessage(
  toolName: string,
  problem: string,
): string {
  return `tool "${toolName}" presentation.icon ${problem}`;
}

/**
 * `bb.providers.register` refusal for a plugin whose manifest declares no
 * `bb.host` entry: a declaration is metadata, and the bridge it runs on is
 * that entry.
 */
export function providerWithoutBridgeMessage(providerId: string): string {
  return `provider "${providerId}" has no bridge to run on: this plugin declares no "bb.host" entry in its manifest`;
}

/**
 * Files a hook handler under its key in a per-hook record.
 *
 * The record is a mapped type over the hook-name union, so writing to it
 * through a generic key is not expressible soundly in TypeScript: this call
 * site knows `handler` matches `hook`, but the checker only knows both range
 * over the union and so demands their intersection. The erasure is confined to
 * this one function; every READ is sound, because a slot is typed for its own
 * hook and the runner builds the context for the hook it read the handler from.
 *
 * Shared by the real host (`plugin-api.ts`) and the fake one so both register
 * hooks by the same rule, which is the point of every other helper here.
 */
export function storePluginHook<K extends PluginHookName>(
  records: { [N in PluginHookName]: PluginHookHandler<N> | null },
  hook: K,
  handler: PluginHookHandler<K>,
): void {
  (records as Record<PluginHookName, unknown>)[hook] = handler;
}

/** The refusal a second handler for one hook from one plugin gets. */
export function pluginHookAlreadyRegisteredMessage(
  hook: PluginHookName,
): string {
  return `a "${hook}" hook handler is already registered by this plugin`;
}

export function createPluginHooks(
  assertLive: () => void,
  requestRecheck: (hook: PluginHookName) => void,
) {
  const records: { [K in PluginHookName]: PluginHookHandler<K> | null } = {
    "message.dispatch": null,
    "thread.delete_finalize": null,
  };
  const api: PluginHooks = {
    on(hook, handler) {
      assertLive();
      if (records[hook] !== null)
        throw Error(pluginHookAlreadyRegisteredMessage(hook));
      storePluginHook(records, hook, handler);
    },
    async recheck(hook) {
      assertLive();
      requestRecheck(hook);
    },
  };
  return { records, api };
}

export const ENVIRONMENT_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const ENVIRONMENT_PROVIDER_DISPLAY_NAME_MAX_CHARS = 80;
export const ENVIRONMENT_PROVIDER_DESCRIPTION_MAX_CHARS = 200;

export const ENVIRONMENT_PROVIDER_REQUIREMENT_NAMES = [
  "projectCheckout",
  "gitCheckout",
  "gitRemote",
  "projectless",
] as const;

export type NormalizedPluginEnvironmentProviderRequirements = {
  [K in (typeof ENVIRONMENT_PROVIDER_REQUIREMENT_NAMES)[number]]: boolean;
};

export const environmentCompositionSchema = z
  .object({
    id: z.string().regex(ENVIRONMENT_PROVIDER_ID_PATTERN),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(ENVIRONMENT_PROVIDER_DISPLAY_NAME_MAX_CHARS),
    description: z
      .string()
      .trim()
      .min(1)
      .max(ENVIRONMENT_PROVIDER_DESCRIPTION_MAX_CHARS)
      .optional()
      .transform((value) => value ?? null),
    icon: z
      .string()
      .trim()
      .min(1)
      .transform((icon) =>
        isPluginOwnedIconPath(icon)
          ? validateProviderRelativePath(icon, "Composition icon")
          : icon,
      )
      .optional()
      .transform((value) => value ?? null),
    machineProviderId: z.string().regex(ENVIRONMENT_PROVIDER_ID_PATTERN),
    environmentProviderId: z.string().regex(ENVIRONMENT_PROVIDER_ID_PATTERN),
  })
  .strict();
export type NormalizedPluginEnvironmentComposition = z.infer<
  typeof environmentCompositionSchema
>;

interface NormalizedPluginEnvironmentProviderCommon {
  id: string;
  displayName: string;
  description: string | null;
  icon: string | null;
  requires: NormalizedPluginEnvironmentProviderRequirements;
  inputs: StandardSchemaV1 | null;
  inputsJsonSchema: JsonValue | null;
  availability: NonNullable<
    PluginEnvironmentProviderDeclaration["availability"]
  > | null;
  /** Version 2's own, or version 1's `experimental_existingPath` as a reusing location. */
  locate: NonNullable<PluginEnvironmentProviderDeclaration["locate"]> | null;
  remove: PluginEnvironmentProviderDeclaration["remove"];
}

type ProviderModule =
  import("../environment-provider.js").PluginEnvironmentProviderDefinition;
type V2ValidateContext =
  import("../environment-provider.js").PluginEnvironmentProviderValidateContext;
type V2CreateContext =
  import("../environment-provider.js").PluginEnvironmentProviderCreateContext;
type V2RestoreContext =
  import("../environment-provider.js").PluginEnvironmentProviderRestoreContext;
type CreateResult =
  import("../environment-provider.js").PluginEnvironmentProviderCreateResult;

/**
 * The contexts of a provider declared without `apiVersion` (version 1). The
 * public types offer only version 2; core still runs version-1 providers
 * built against earlier SDKs through this adapter.
 */
export type PluginEnvironmentProviderV1ValidateContext = Omit<
  V2ValidateContext,
  "projectCheckout"
> & {
  projectCheckout: { path: string; experimental_ownsPath: boolean } | null;
};

type V1OperationContext = PluginEnvironmentProviderV1ValidateContext &
  Pick<V2CreateContext, "attempt" | "pathKey" | "report" | "signal"> & {
    thread: import("@bb/server-contract").ThreadResponse;
    experimental_claimPath(path: string): Promise<boolean>;
  };

export type PluginEnvironmentProviderV1CreateContext = V1OperationContext & {
  suggestedBranchName: string;
};

export type PluginEnvironmentProviderV1RestoreContext = V1OperationContext &
  Pick<V2RestoreContext, "previous">;

export interface PluginEnvironmentProviderV1Policy {
  retireGraceMs: number | null;
  pathKeys: "per-thread" | "per-attempt";
}

export interface PluginEnvironmentProviderV1Declaration extends Omit<
  ProviderModule,
  "apiVersion" | "policy" | "validate" | "create" | "restore"
> {
  apiVersion?: 1;
  policy?: Partial<PluginEnvironmentProviderV1Policy>;
  validate?(
    context: PluginEnvironmentProviderV1ValidateContext,
  ):
    | import("../backend-contract.js").PluginEnvironmentValidateDecision
    | Promise<
        import("../backend-contract.js").PluginEnvironmentValidateDecision
      >;
  experimental_existingPath?(
    inputs: V2ValidateContext["inputs"],
  ): string | null;
  create(
    context: PluginEnvironmentProviderV1CreateContext,
  ): Promise<CreateResult>;
  restore?(
    context: PluginEnvironmentProviderV1RestoreContext,
  ): Promise<CreateResult>;
}

interface NormalizedPluginEnvironmentProviderV1 {
  apiVersion: 1;
  validate: NonNullable<
    PluginEnvironmentProviderV1Declaration["validate"]
  > | null;
  create: PluginEnvironmentProviderV1Declaration["create"];
  restore: NonNullable<
    PluginEnvironmentProviderV1Declaration["restore"]
  > | null;
  policy: PluginEnvironmentProviderV1Policy;
}

interface NormalizedPluginEnvironmentProviderV2 {
  apiVersion: 2;
  validate: NonNullable<ProviderModule["validate"]> | null;
  create: ProviderModule["create"];
  restore: NonNullable<ProviderModule["restore"]> | null;
  policy: import("../environment-provider.js").PluginEnvironmentProviderPolicy;
}

/** Normalized once at registration; `apiVersion` selects the context shape core builds for create and restore. */
export type NormalizedPluginEnvironmentProvider =
  NormalizedPluginEnvironmentProviderCommon &
    (
      | NormalizedPluginEnvironmentProviderV1
      | NormalizedPluginEnvironmentProviderV2
    );

type ProviderNoun = "environment provider" | "machine provider";

function requireProviderIdAndDisplayName(
  noun: ProviderNoun,
  declaration: { id: string; displayName: string },
): { id: string; displayName: string } {
  if (typeof declaration !== "object" || declaration === null) {
    throw new Error(`${noun} declaration must be an object`);
  }
  const id = declaration.id;
  if (typeof id !== "string" || !ENVIRONMENT_PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      `invalid ${noun} id ${JSON.stringify(id)} — use 2-64 lowercase letters, digits, or "-", starting with a letter or digit`,
    );
  }
  const displayName =
    typeof declaration.displayName === "string"
      ? declaration.displayName.trim()
      : "";
  if (
    displayName.length === 0 ||
    displayName.length > ENVIRONMENT_PROVIDER_DISPLAY_NAME_MAX_CHARS
  ) {
    throw new Error(
      `${noun} "${id}" needs a displayName of 1-${ENVIRONMENT_PROVIDER_DISPLAY_NAME_MAX_CHARS} characters`,
    );
  }
  return { id, displayName };
}

function assertProviderIconShape(
  noun: ProviderNoun,
  id: string,
  icon: string,
): void {
  if (isPluginOwnedIconPath(icon)) {
    validateProviderRelativePath(icon, `"${id}" icon`);
  } else if (!isNamespacedGlyph(icon) && /[/\\]/u.test(icon)) {
    throw new Error(
      `${noun} "${id}" icon must be a glyph, declared icon, or plugin-relative path`,
    );
  }
}

function assertOptionalFunction(
  noun: ProviderNoun,
  id: string,
  value: unknown,
  phrase: string,
): void {
  if (value !== undefined && typeof value !== "function") {
    throw new Error(
      `${noun} "${id}" declares ${phrase} that is not a function`,
    );
  }
}

function normalizeProviderInputs(
  noun: ProviderNoun,
  id: string,
  inputs: StandardSchemaV1 | undefined,
): { schema: StandardSchemaV1; jsonSchema: JsonValue } | null {
  if (inputs === undefined) {
    return null;
  }
  if (!isStandardSchema(inputs)) {
    throw new Error(
      `${noun} "${id}" declares an inputs that is not a Standard Schema v1 validator`,
    );
  }
  let converted: unknown;
  try {
    converted = JSON.parse(JSON.stringify(standardSchemaToJsonSchema(inputs)));
  } catch (error) {
    throw new Error(
      `${noun} "${id}" declares an inputs validator that cannot be published as JSON Schema (${
        error instanceof Error ? error.message : String(error)
      }) — declare it with zod 4 or a validator exposing toJSONSchema()`,
    );
  }
  const jsonSchema = jsonValueSchema.safeParse(converted);
  if (!jsonSchema.success) {
    throw new Error(
      `${noun} "${id}" declares an inputs schema whose JSON Schema is not JSON-serializable`,
    );
  }
  return { schema: inputs, jsonSchema: jsonSchema.data };
}

/** Either context version; `apiVersion` tells them apart at runtime. */
export type AnyPluginEnvironmentProviderDeclaration =
  | PluginEnvironmentProviderDeclaration
  | PluginEnvironmentProviderV1Declaration;

export function validatePluginEnvironmentProviderDeclaration(
  declaration: AnyPluginEnvironmentProviderDeclaration,
): NormalizedPluginEnvironmentProvider {
  const { id, displayName } = requireProviderIdAndDisplayName(
    "environment provider",
    declaration,
  );
  const description = z
    .string()
    .trim()
    .min(1)
    .max(ENVIRONMENT_PROVIDER_DESCRIPTION_MAX_CHARS)
    .optional()
    .transform((value) => value ?? null)
    .parse(declaration.description);
  const icon = z
    .string()
    .trim()
    .min(1)
    .optional()
    .transform((value) => value ?? null)
    .parse(declaration.icon);
  if (icon !== null) {
    assertProviderIconShape("environment provider", id, icon);
  }
  const requires = normalizeEnvironmentProviderRequirements(id, declaration);
  const inputs = normalizeProviderInputs(
    "environment provider",
    id,
    declaration.inputs,
  );
  if (
    typeof declaration.create !== "function" ||
    typeof declaration.remove !== "function"
  ) {
    throw new Error(
      `environment provider "${id}" must declare create and remove functions`,
    );
  }
  assertOptionalFunction(
    "environment provider",
    id,
    declaration.validate,
    "a validate",
  );
  assertOptionalFunction(
    "environment provider",
    id,
    declaration.availability,
    "availability",
  );
  const existingPath =
    declaration.apiVersion === 2
      ? undefined
      : declaration.experimental_existingPath;
  const locate = declaration.locate;
  assertOptionalFunction(
    "environment provider",
    id,
    existingPath,
    "experimental_existingPath",
  );
  assertOptionalFunction("environment provider", id, locate, "a locate");
  assertOptionalFunction(
    "environment provider",
    id,
    declaration.restore,
    "a restore",
  );
  const common: NormalizedPluginEnvironmentProviderCommon = {
    id,
    displayName,
    description,
    icon,
    requires,
    inputs: inputs === null ? null : inputs.schema,
    inputsJsonSchema: inputs === null ? null : inputs.jsonSchema,
    availability: declaration.availability ?? null,
    locate:
      locate ??
      (existingPath === undefined
        ? null
        : ({ inputs }) => {
            const path = existingPath(inputs);
            return path === null ? null : { path, reuse: true };
          }),
    remove: declaration.remove,
  };
  if (declaration.apiVersion === 2) {
    return {
      ...common,
      apiVersion: 2,
      validate: declaration.validate ?? null,
      create: declaration.create,
      restore: declaration.restore ?? null,
      policy: environmentProviderV2PolicySchema.parse(declaration.policy ?? {}),
    };
  }
  if (declaration.apiVersion !== undefined && declaration.apiVersion !== 1) {
    throw new Error(
      `environment provider "${id}" declares apiVersion ${JSON.stringify(declaration.apiVersion)}; this bb supports 1 and 2`,
    );
  }
  return {
    ...common,
    apiVersion: 1,
    validate: declaration.validate ?? null,
    create: declaration.create,
    restore: declaration.restore ?? null,
    policy: environmentProviderPolicySchema.parse(declaration.policy ?? {}),
  };
}

function normalizeEnvironmentProviderRequirements(
  id: string,
  declaration: Pick<PluginEnvironmentProviderDeclaration, "requires">,
): NormalizedPluginEnvironmentProviderRequirements {
  const requires = declaration.requires ?? {};
  if (
    typeof requires !== "object" ||
    requires === null ||
    Array.isArray(requires)
  ) {
    throw new Error(
      `environment provider "${id}" declares a requires that is not an object`,
    );
  }
  const normalized = {} as NormalizedPluginEnvironmentProviderRequirements;
  for (const name of ENVIRONMENT_PROVIDER_REQUIREMENT_NAMES) {
    const value = requires[name];
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error(
        `environment provider "${id}" declares a requires.${name} that is not a boolean`,
      );
    }
    normalized[name] = value === true;
  }
  if (normalized.gitCheckout) {
    normalized.projectCheckout = true;
  }
  if (
    normalized.projectless &&
    (normalized.projectCheckout || normalized.gitRemote)
  ) {
    throw new Error(
      `environment provider "${id}" declares requires.projectless together with a project requirement — a projectless thread has no checkout or remote`,
    );
  }
  return normalized;
}

const environmentProviderPolicySchema = z
  .object({
    retireGraceMs: z.number().int().nonnegative().nullable().default(300_000),
    pathKeys: z.enum(["per-thread", "per-attempt"]).default("per-thread"),
  })
  .strict();

const environmentProviderV2PolicySchema = z
  .object({
    retireGraceMs: z.number().int().nonnegative().nullable().default(300_000),
    pathKeys: z
      .enum(["per-environment", "per-attempt"])
      .default("per-environment"),
  })
  .strict();

export const MACHINE_PROVIDER_DESCRIPTION_MAX_CHARS = 200;

export interface NormalizedPluginMachineProvider {
  id: string;
  displayName: string;
  description: string;
  icon: string;
  ephemeral: boolean;
  /** `null` when the provider's machines can reach every server route kind. */
  reachableServerRouteKinds: ServerAccessRouteKind[] | null;
  inputs: StandardSchemaV1 | null;
  inputsJsonSchema: JsonValue | null;
  availability: NonNullable<
    PluginMachineProviderDeclaration["availability"]
  > | null;
  validate: NonNullable<PluginMachineProviderDeclaration["validate"]> | null;
  reconcileCleanup: PluginMachineProviderDeclaration["reconcileCleanup"];
  create: PluginMachineProviderDeclaration["create"];
  suspend: NonNullable<PluginMachineProviderDeclaration["suspend"]> | null;
  resume: NonNullable<PluginMachineProviderDeclaration["resume"]> | null;
  remove: PluginMachineProviderDeclaration["remove"];
}

export function validatePluginMachineProviderDeclaration(
  declaration: PluginMachineProviderDeclaration,
): NormalizedPluginMachineProvider {
  const { id, displayName } = requireProviderIdAndDisplayName(
    "machine provider",
    declaration,
  );
  const description = z
    .string()
    .trim()
    .min(1)
    .max(MACHINE_PROVIDER_DESCRIPTION_MAX_CHARS)
    .parse(declaration.description);
  const icon = z.string().trim().min(1).parse(declaration.icon);
  assertProviderIconShape("machine provider", id, icon);
  const ephemeral = z.boolean().default(false).parse(declaration.ephemeral);
  const reachableServerRouteKinds =
    declaration.reachableServerRouteKinds === undefined
      ? null
      : z
          .array(
            z.enum(["local-network", "private-overlay", "relay", "custom"]),
          )
          .min(1)
          .parse([...declaration.reachableServerRouteKinds]);
  const inputs = normalizeProviderInputs(
    "machine provider",
    id,
    declaration.inputs,
  );
  if (
    typeof declaration.create !== "function" ||
    typeof declaration.reconcileCleanup !== "function" ||
    typeof declaration.remove !== "function"
  ) {
    throw new Error(
      `machine provider "${id}" must declare create, reconcileCleanup and remove functions`,
    );
  }
  const hasSuspend = typeof declaration.suspend === "function";
  const hasResume = typeof declaration.resume === "function";
  if (hasSuspend !== hasResume) {
    throw new Error(
      `machine provider "${id}" must declare suspend and resume together`,
    );
  }
  assertOptionalFunction(
    "machine provider",
    id,
    declaration.validate,
    "a validate",
  );
  assertOptionalFunction(
    "machine provider",
    id,
    declaration.availability,
    "availability",
  );

  return {
    id,
    displayName,
    description,
    icon,
    ephemeral,
    reachableServerRouteKinds,
    inputs: inputs === null ? null : inputs.schema,
    inputsJsonSchema: inputs === null ? null : inputs.jsonSchema,
    availability: declaration.availability ?? null,
    validate: declaration.validate ?? null,
    reconcileCleanup: declaration.reconcileCleanup,
    create: declaration.create,
    suspend: declaration.suspend ?? null,
    resume: declaration.resume ?? null,
    remove: declaration.remove,
  };
}

type RegisteredServerAccessProviderDeclaration = Omit<
  ServerAccessProviderDeclaration,
  "routeKind"
> & { routeKind?: ServerAccessProviderDeclaration["routeKind"] };

export function validateServerAccessProviderDeclaration(
  declaration: RegisteredServerAccessProviderDeclaration,
): ServerAccessProviderDeclaration {
  if (typeof declaration !== "object" || declaration === null)
    throw new Error("Invalid server access provider declaration");
  if (
    typeof declaration.id !== "string" ||
    !/^[a-z][a-z0-9-]*$/u.test(declaration.id) ||
    declaration.id === "direct"
  )
    throw new Error("Invalid or reserved server access provider id");
  if (
    declaration.routeKind !== undefined &&
    !["local-network", "private-overlay", "relay", "custom"].includes(
      declaration.routeKind,
    )
  )
    throw new Error("Invalid server access route kind");
  if (
    typeof declaration.displayName !== "string" ||
    !declaration.displayName.trim() ||
    typeof declaration.description !== "string" ||
    !declaration.description.trim() ||
    typeof declaration.availability !== "function" ||
    typeof declaration.acquire !== "function" ||
    typeof declaration.release !== "function"
  )
    throw new Error("Invalid server access provider declaration");
  return {
    id: declaration.id,
    displayName: declaration.displayName,
    description: declaration.description,
    routeKind: declaration.routeKind ?? "custom",
    availability: () => declaration.availability(),
    acquire: (context) => declaration.acquire(context),
    release: (context) => declaration.release(context),
  };
}

const LEGACY_UNKNOWN_MIGRATION_HASH = "legacy-unknown";

function migrationStatementHash(statement: string): string {
  return createHash("sha256").update(statement).digest("hex");
}

export function runPluginStorageMigrations(
  database: Database.Database,
  statements: string[],
): void {
  database.exec(
    "CREATE TABLE IF NOT EXISTS _bb_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, statement_hash TEXT)",
  );
  const migrationColumns = database
    .prepare<[], { name: string }>("PRAGMA table_info(_bb_migrations)")
    .all();
  if (!migrationColumns.some((column) => column.name === "statement_hash")) {
    database.exec("ALTER TABLE _bb_migrations ADD COLUMN statement_hash TEXT");
  }
  const rows = database
    .prepare<[], { id: number; statement_hash: string | null }>(
      "SELECT id, statement_hash FROM _bb_migrations ORDER BY id",
    )
    .all();
  const applied = new Map<number, string | null>();
  for (const row of rows) applied.set(row.id, row.statement_hash);
  const statementHashes = statements.map(migrationStatementHash);
  statementHashes.forEach((statementHash, index) => {
    const recordedHash = applied.get(index);
    if (
      recordedHash !== undefined &&
      recordedHash !== null &&
      recordedHash !== statementHash
    ) {
      throw new Error(
        `migration ${index} does not match the recorded statement; append a new migration instead of changing or reusing an index`,
      );
    }
  });
  const adopt = database.prepare(
    "UPDATE _bb_migrations SET statement_hash = ? WHERE id = ? AND statement_hash IS NULL",
  );
  const record = database.prepare(
    "INSERT INTO _bb_migrations (id, applied_at, statement_hash) VALUES (?, ?, ?)",
  );
  database.transaction(() => {
    for (const row of rows) {
      if (row.statement_hash !== null) continue;
      adopt.run(
        statementHashes[row.id] ?? LEGACY_UNKNOWN_MIGRATION_HASH,
        row.id,
      );
    }
    statements.forEach((statement, index) => {
      if (applied.has(index)) return;
      database.exec(statement);
      record.run(index, Date.now(), statementHashes[index]);
    });
  })();
}

const OAUTH_SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]+$/u;

export function normalizeHttpRouteRegistration(
  method: string,
  path: string,
  handler: unknown,
  opts: PluginHttpRouteOptions | undefined,
  existingRoutes: readonly { method: string; path: string }[],
): {
  method: string;
  path: string;
  auth: PluginHttpAuthMode;
  oauthScope: string | null;
  prefix: boolean;
} {
  const normalizedMethod = String(method).toUpperCase();
  if (!PLUGIN_HTTP_METHODS.has(normalizedMethod)) {
    throw new Error(
      `invalid http method "${String(method)}" — use one of: ${[...PLUGIN_HTTP_METHODS].join(", ")}`,
    );
  }
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new Error(
      `http route path must be a string starting with "/", got ${JSON.stringify(path)}`,
    );
  }
  if (typeof handler !== "function") {
    throw new Error(
      `http route handler for ${normalizedMethod} ${path} must be a function`,
    );
  }
  const auth = opts?.auth ?? "local";
  if (auth !== "local" && auth !== "token" && auth !== "none") {
    throw new Error(
      `invalid auth mode "${String(auth)}" for ${normalizedMethod} ${path} — use "local", "token", or "none"`,
    );
  }
  const oauthScope = opts?.experimental_oauthScope ?? null;
  if (oauthScope !== null) {
    if (typeof oauthScope !== "string" || !OAUTH_SCOPE_TOKEN.test(oauthScope)) {
      throw new Error(
        `experimental_oauthScope for ${normalizedMethod} ${path} must be one OAuth scope token, got ${JSON.stringify(oauthScope)}`,
      );
    }
    if (auth !== "local") {
      throw new Error(
        `experimental_oauthScope for ${normalizedMethod} ${path} needs auth "local", got "${auth}"`,
      );
    }
  }
  if (
    existingRoutes.some(
      (route) => route.method === normalizedMethod && route.path === path,
    )
  ) {
    throw new Error(
      `http route ${normalizedMethod} ${path} is already registered`,
    );
  }
  const prefix = opts?.experimental_prefix ?? false;
  if (typeof prefix !== "boolean") {
    throw new Error(
      `experimental_prefix for ${normalizedMethod} ${path} must be a boolean`,
    );
  }
  if (prefix && path.endsWith("/")) {
    throw new Error(
      `experimental_prefix route ${normalizedMethod} ${path} must not end with "/"`,
    );
  }
  return { method: normalizedMethod, path, auth, oauthScope, prefix };
}

/** An exact route wins; otherwise the longest prefix route above `path` does. */
export function findHttpRoute<
  TRoute extends { method: string; path: string; prefix: boolean },
>(routes: readonly TRoute[], method: string, path: string): TRoute | undefined {
  const candidates = routes.filter((route) => route.method === method);
  return (
    candidates.find((route) => route.path === path) ??
    candidates
      .filter((route) => route.prefix && path.startsWith(`${route.path}/`))
      .sort((left, right) => right.path.length - left.path.length)[0]
  );
}

export function normalizeWebSocketRouteRegistration(
  path: string,
  handler: unknown,
  opts: { auth?: PluginHttpAuthMode } | undefined,
  existingRoutes: readonly { path: string }[],
): { path: string; auth: PluginHttpAuthMode } {
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new Error(
      `websocket route path must be a string starting with "/", got ${JSON.stringify(path)}`,
    );
  }
  if (typeof handler !== "function") {
    throw new Error(`websocket route handler for ${path} must be a function`);
  }
  const auth = opts?.auth ?? "local";
  if (auth !== "local" && auth !== "token" && auth !== "none") {
    throw new Error(
      `invalid auth mode "${String(auth)}" for websocket ${path} — use "local", "token", or "none"`,
    );
  }
  if (existingRoutes.some((route) => route.path === path)) {
    throw new Error(`websocket route ${path} is already registered`);
  }
  return { path, auth };
}

type RpcRegistrationRecord = {
  declarations: ContractTagDeclarations<unknown, unknown>;
  publication: ReturnType<typeof publishRpcMethod>;
  inputSchema: StandardSchemaV1;
  outputSchema: StandardSchemaV1;
  handler: (
    input: unknown,
    context: ExperimentalPluginRpcHandlerContext,
  ) => unknown;
};

export function normalizeRpcRegistration(
  contract: unknown,
  handlers: unknown,
  registered: ReadonlyMap<string, unknown>,
  options: unknown,
): Array<[string, RpcRegistrationRecord]> {
  if (
    typeof contract !== "object" ||
    contract === null ||
    Array.isArray(contract)
  ) {
    throw new Error("rpc.register contract must be an object");
  }
  if (
    typeof handlers !== "object" ||
    handlers === null ||
    Array.isArray(handlers)
  ) {
    throw new Error("rpc.register handlers must be an object");
  }
  const publicationOptions = readRpcPublicationOptions(options);
  const pending: Array<[string, RpcRegistrationRecord]> = [];
  const contractEntries = Object.entries(contract);
  const contractNames = new Set(contractEntries.map(([name]) => name));
  for (const extraName of Object.keys(handlers)) {
    if (!contractNames.has(extraName)) {
      throw new Error(
        `rpc handler "${extraName}" has no matching contract method`,
      );
    }
  }
  for (const [name, methodContractValue] of contractEntries) {
    if (!RPC_METHOD_PATTERN.test(name)) {
      throw new Error(
        `invalid rpc method name "${name}" — use dot-separated segments with letters, digits, "-" and "_"`,
      );
    }
    const methodContract = readRpcMethodContract(name, methodContractValue);
    const handler = Reflect.get(handlers, name);
    if (typeof handler !== "function") {
      throw new Error(`rpc method "${name}" must provide a handler function`);
    }
    if (registered.has(name)) {
      throw new Error(`rpc method "${name}" is already registered`);
    }
    pending.push([
      name,
      {
        publication: publishRpcMethod(name, methodContract, publicationOptions),
        declarations: methodContract,
        inputSchema: methodContract.input,
        outputSchema: methodContract.output,
        handler,
      },
    ]);
  }
  return pending;
}

export function normalizeRealtimePayload(
  channel: string,
  payload: unknown,
): unknown {
  if (typeof channel !== "string" || channel.length === 0) {
    throw new Error("realtime channel must be a non-empty string");
  }
  if (payload === undefined) return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(payload);
  } catch {
    json = undefined;
  }
  if (json === undefined) {
    throw new Error(
      `realtime payload for channel "${channel}" is not JSON-serializable`,
    );
  }
  return JSON.parse(json);
}

export function createBackgroundRegistrar(
  assertLive: () => void,
  services: ReturnType<typeof validateBackgroundServiceRegistration>[],
  schedules: ReturnType<typeof validateScheduleRegistration>[],
  parseCron: (expression: string) => void,
): PluginBackground {
  return {
    service(name, service) {
      assertLive();
      services.push(
        validateBackgroundServiceRegistration(name, service, services),
      );
    },
    schedule(name, cron, fn) {
      assertLive();
      schedules.push(
        validateScheduleRegistration(name, cron, fn, schedules, parseCron),
      );
    },
  };
}

export function validateBackgroundServiceRegistration(
  name: string,
  service: { start(signal: AbortSignal): void | Promise<void> },
  existing: readonly { name: string }[],
): { name: string; start: (signal: AbortSignal) => void | Promise<void> } {
  if (typeof name !== "string" || !BACKGROUND_NAME_PATTERN.test(name)) {
    throw new Error(
      `invalid service name ${JSON.stringify(name)} — use letters, digits, "-" and "_"`,
    );
  }
  if (existing.some((record) => record.name === name)) {
    throw new Error(`background service "${name}" is already registered`);
  }
  if (typeof service?.start !== "function") {
    throw new Error(
      `background service "${name}" must provide a start(signal) function`,
    );
  }
  return { name, start: service.start.bind(service) };
}

export function validateScheduleRegistration(
  name: string,
  cron: string,
  fn: () => void | Promise<void>,
  existing: readonly { name: string }[],
  parseCron: (cron: string) => void,
): { name: string; cron: string; fn: () => void | Promise<void> } {
  if (typeof name !== "string" || !BACKGROUND_NAME_PATTERN.test(name)) {
    throw new Error(
      `invalid schedule name ${JSON.stringify(name)} — use letters, digits, "-" and "_"`,
    );
  }
  if (existing.some((record) => record.name === name)) {
    throw new Error(`schedule "${name}" is already registered`);
  }
  try {
    parseCron(String(cron));
  } catch (error) {
    throw new Error(
      `invalid cron ${JSON.stringify(cron)} for schedule "${name}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (typeof fn !== "function") {
    throw new Error(`schedule "${name}" must provide a function`);
  }
  return { name, cron: String(cron), fn };
}

export function normalizeCliRegistration(
  registration: PluginCliRegistration,
  alreadyRegistered: boolean,
): {
  name: string;
  summary: string;
  commands: PluginCliCommandInfo[];
  rendersHelp: boolean;
  run: PluginCliRegistration["run"];
} {
  if (alreadyRegistered) {
    throw new Error("cli command is already registered");
  }
  const name = registration?.name;
  if (typeof name !== "string" || !CLI_COMMAND_NAME_PATTERN.test(name)) {
    throw new Error(
      `invalid cli command name ${JSON.stringify(name)} — use lowercase letters, digits, and "-"`,
    );
  }
  if (
    typeof registration.summary !== "string" ||
    registration.summary.trim().length === 0
  ) {
    throw new Error(`cli command "${name}" must provide a summary`);
  }
  const commands = registration.commands ?? [];
  if (!Array.isArray(commands)) {
    throw new Error(`cli command "${name}" commands must be an array`);
  }
  const validatedCommands = commands.map((command, index) => {
    if (
      typeof command?.name !== "string" ||
      !CLI_COMMAND_NAME_PATTERN.test(command.name) ||
      typeof command.summary !== "string" ||
      typeof command.usage !== "string"
    ) {
      throw new Error(
        `cli command "${name}" commands[${index}] must be { name: [a-z0-9-]+, summary, usage }`,
      );
    }
    return {
      name: command.name,
      summary: command.summary,
      usage: command.usage,
    };
  });
  if (typeof registration.run !== "function") {
    throw new Error(
      `cli command "${name}" must provide a run(argv, ctx) function`,
    );
  }
  return {
    name,
    summary: registration.summary,
    commands: validatedCommands,
    rendersHelp: registration.rendersHelp === true,
    run: registration.run.bind(registration),
  };
}

type AgentToolExecute = (
  params: unknown,
  ctx: PluginAgentToolContext,
) => PluginAgentToolResult | Promise<PluginAgentToolResult>;

type AgentToolParse = (
  input: unknown,
) => { ok: true; value: unknown } | { ok: false; error: string };

export function normalizeAgentToolRegistration(args: {
  pluginId: string;
  declaredIconNames: ReadonlySet<string>;
  tool: {
    name: string;
    description: string;
    instructions?: string;
    presentation?: PluginRowPresentation;
    experimental_alwaysListed?: boolean;
    parameters: unknown;
    execute(
      params: never,
      ctx: PluginAgentToolContext,
    ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
  };
}): {
  name: string;
  description: string;
  presentation: PluginRowPresentation | null;
  instructions: string | null;
  alwaysListed: boolean;
  inputSchema: unknown;
  parse: AgentToolParse;
  execute: AgentToolExecute;
} {
  const { pluginId, declaredIconNames, tool } = args;
  const name = tool?.name;
  if (typeof name !== "string" || !AGENT_TOOL_NAME_PATTERN.test(name)) {
    throw new Error(
      `invalid tool name ${JSON.stringify(name)} — use letters, digits, "-" and "_"`,
    );
  }
  if (RESERVED_AGENT_TOOL_NAMES.includes(name)) {
    throw new Error(
      `tool name "${name}" is a built-in bb tool — pick another name`,
    );
  }
  rejectStaleAgentToolFields(name, tool);
  if (
    typeof tool.description !== "string" ||
    tool.description.trim().length === 0
  ) {
    throw new Error(`tool "${name}" must provide a description`);
  }
  if (
    tool.instructions !== undefined &&
    typeof tool.instructions !== "string"
  ) {
    throw new Error(`tool "${name}" instructions must be a string`);
  }
  if (
    typeof tool.instructions === "string" &&
    tool.instructions.length > PLUGIN_AGENT_STATIC_INSTRUCTIONS_MAX_CHARS
  ) {
    throw new Error(
      `tool "${name}" instructions exceed the ${PLUGIN_AGENT_STATIC_INSTRUCTIONS_MAX_CHARS}-character limit`,
    );
  }
  const presentation = parsePluginRowPresentation(
    `tool "${name}"`,
    tool.presentation,
  );
  if (presentation?.icon !== undefined) {
    const problem = undeclaredIconProblem(
      pluginId,
      declaredIconNames,
      presentation.icon.glyph,
    );
    if (problem !== null) {
      throw new Error(agentToolIconRefusalMessage(name, problem));
    }
  }
  if (typeof tool.execute !== "function") {
    throw new Error(
      `tool "${name}" must provide an execute(params, ctx) function`,
    );
  }
  if (
    tool.experimental_alwaysListed !== undefined &&
    typeof tool.experimental_alwaysListed !== "boolean"
  ) {
    throw new Error(
      `tool "${name}" experimental_alwaysListed must be a boolean`,
    );
  }
  const parameters: unknown = tool.parameters;
  let inputSchema: unknown;
  let parse: AgentToolParse;
  if (isZodSchemaLike(parameters)) {
    try {
      inputSchema = zodSchemaToJsonSchema(parameters);
    } catch (error) {
      throw new Error(
        `tool "${name}" parameters look like a zod schema but could not be converted to JSON Schema (${
          error instanceof Error ? error.message : String(error)
        }) — use zod 4, or pass a plain JSON-schema object`,
      );
    }
    parse = (input) => {
      const result = parameters.safeParse(input);
      if (result.success) return { ok: true, value: result.data };
      return { ok: false, error: summarizeParseIssues(result.error) };
    };
  } else if (
    typeof parameters === "object" &&
    parameters !== null &&
    !Array.isArray(parameters)
  ) {
    try {
      inputSchema = JSON.parse(JSON.stringify(parameters));
    } catch {
      throw new Error(
        `tool "${name}" parameters JSON schema is not JSON-serializable`,
      );
    }
    parse = (input) => ({ ok: true, value: input });
  } else {
    throw new Error(
      `tool "${name}" parameters must be a zod schema or a JSON-schema object`,
    );
  }
  assertNoRecursiveJsonSchemaReferences(
    inputSchema,
    `tool "${name}" parameters`,
  );
  return {
    name,
    description: tool.description,
    presentation,
    instructions:
      tool.instructions !== undefined && tool.instructions.trim().length > 0
        ? tool.instructions
        : null,
    alwaysListed: tool.experimental_alwaysListed === true,
    inputSchema,
    parse,
    execute: (tool.execute as AgentToolExecute).bind(tool),
  };
}

export function normalizeMentionProviderRegistration(
  provider: PluginMentionProviderRegistration,
  existing: readonly { id: string }[],
): {
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
  search: PluginMentionProviderRegistration["search"];
  resolve: PluginMentionProviderRegistration["resolve"];
} {
  const id = provider?.id;
  if (typeof id !== "string" || !MENTION_PROVIDER_ID_PATTERN.test(id)) {
    throw new Error(
      `invalid mention provider id ${JSON.stringify(id)} — use letters, digits, "-" and "_"`,
    );
  }
  if (existing.some((record) => record.id === id)) {
    throw new Error(`mention provider "${id}" is already registered`);
  }
  if (
    typeof provider.label !== "string" ||
    provider.label.trim().length === 0
  ) {
    throw new Error(`mention provider "${id}" must provide a label`);
  }
  if (typeof provider.search !== "function") {
    throw new Error(
      `mention provider "${id}" must provide a search({ query, projectId, threadId }) function`,
    );
  }
  if (typeof provider.resolve !== "function") {
    throw new Error(
      `mention provider "${id}" must provide a resolve(itemId) function`,
    );
  }
  return {
    id,
    label: provider.label.trim(),
    triggers: normalizeMentionProviderTriggers(id, provider.triggers),
    search: provider.search.bind(provider),
    resolve: provider.resolve.bind(provider),
  };
}

export interface NormalizedPluginInteractionRequest {
  threadId: string;
  rendererId: string;
  title: string;
  payload: JsonValue;
  timeoutMs: number;
  presentation: PluginRowPresentation | null;
  describeSubmission: NonNullable<
    PluginInteractionRequest["describeSubmission"]
  > | null;
}

export function normalizeInteractionRequest(
  request: PluginInteractionRequest,
): NormalizedPluginInteractionRequest {
  if (!request || typeof request !== "object") {
    throw new Error("ui.requestInput requires an options object");
  }
  if (typeof request.threadId !== "string" || request.threadId.length === 0) {
    throw new Error("ui.requestInput threadId must be a non-empty string");
  }
  if (
    typeof request.rendererId !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(request.rendererId)
  ) {
    throw new Error(
      "ui.requestInput rendererId must use letters, digits, '-' or '_'",
    );
  }
  if (
    typeof request.title !== "string" ||
    request.title.trim().length === 0 ||
    request.title.trim().length > PLUGIN_INTERACTION_MAX_TITLE_LENGTH
  ) {
    throw new Error(
      `ui.requestInput title must be 1-${PLUGIN_INTERACTION_MAX_TITLE_LENGTH} characters`,
    );
  }
  let json: string | undefined;
  try {
    json = JSON.stringify(request.payload);
  } catch {
    throw new Error("ui.requestInput payload must be JSON-serializable");
  }
  if (json === undefined) {
    throw new Error("ui.requestInput payload must be JSON-serializable");
  }
  if (Buffer.byteLength(json, "utf8") > PLUGIN_INTERACTION_MAX_PAYLOAD_BYTES) {
    throw new Error("ui.requestInput payload exceeds 64 KiB");
  }
  const payload = JSON.parse(json) as JsonValue;
  const timeoutMs = request.timeoutMs ?? 10 * 60 * 1000;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > PLUGIN_INTERACTION_MAX_TIMEOUT_MS
  ) {
    throw new Error(
      `ui.requestInput timeoutMs must be between 1 and ${PLUGIN_INTERACTION_MAX_TIMEOUT_MS}`,
    );
  }
  if (
    request.describeSubmission !== undefined &&
    typeof request.describeSubmission !== "function"
  ) {
    throw new Error("ui.requestInput describeSubmission must be a function");
  }
  return {
    threadId: request.threadId,
    rendererId: request.rendererId,
    title: request.title.trim(),
    payload,
    timeoutMs,
    presentation: parsePluginRowPresentation(
      `ui.requestInput form "${request.rendererId}"`,
      request.presentation,
    ),
    describeSubmission: request.describeSubmission ?? null,
  };
}

type AgentRegistrations = import("@get-bb/plugin-sdk").PluginAgents;
type EnvRegistrations = import("@get-bb/plugin-sdk").PluginProviders;

export function createContributionRegistry(assertLive: () => void) {
  const records: import("../decision-events.js").Contributions = {
    agentConfigurationProvider: null,
    instructionProvider: null,
    mcpServersProvider: null,
    providerEnvResolvers: new Map(),
    providerEnvHealthResolvers: new Map(),
  };
  const agents: Pick<
    AgentRegistrations,
    "configure" | "contributeInstructions" | "experimental_contributeMcpServers"
  > = {
    configure(provider) {
      assertLive();
      if (records.agentConfigurationProvider !== null) {
        throw new Error("agent configuration is already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "configure requires a provider function (context) => ({ tools, skills, instructions? })",
        );
      }
      records.agentConfigurationProvider = provider;
    },
    contributeInstructions(provider) {
      assertLive();
      if (records.instructionProvider !== null) {
        throw new Error("agent instructions are already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "contributeInstructions requires a provider function (ctx) => string | null",
        );
      }
      records.instructionProvider = provider;
    },
    experimental_contributeMcpServers(provider) {
      assertLive();
      if (records.mcpServersProvider !== null) {
        throw new Error("agent MCP servers are already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "experimental_contributeMcpServers requires a provider function (context) => servers | null",
        );
      }
      records.mcpServersProvider = provider;
    },
  };
  const providers: Omit<EnvRegistrations, "register"> = {
    experimental_contributeEnv(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment contribution",
        providerId,
        resolve,
        records.providerEnvResolvers,
      );
      records.providerEnvResolvers.set(providerId, resolve);
    },
    experimental_contributeEnvHealth(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment health contribution",
        providerId,
        resolve,
        records.providerEnvHealthResolvers,
      );
      records.providerEnvHealthResolvers.set(providerId, resolve);
    },
  };
  return { records, agents, providers };
}

export function validateProviderEnvContribution(
  label:
    | "provider environment contribution"
    | "provider environment health contribution",
  providerId: string,
  resolve: unknown,
  registered: ReadonlyMap<string, unknown>,
): void {
  if (typeof providerId !== "string" || providerId.trim().length === 0) {
    throw new Error(`${label} requires a provider id`);
  }
  if (registered.has(providerId)) {
    throw new Error(`${label} for "${providerId}" is already registered`);
  }
  if (typeof resolve !== "function") {
    throw new Error(`${label} requires a resolver function`);
  }
}

function normalizePluginAgentToolParameters(args: {
  index: number;
  value: unknown;
}): Record<string, unknown> {
  return normalizeToolParametersSchema(
    `configure() output.tools[${args.index}].parameters`,
    args.value,
  );
}

function normalizeToolParametersSchema(
  label: string,
  value: unknown,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON-schema object`);
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error(`${label} is not JSON-serializable`);
  }
  if (serialized === undefined) {
    throw new Error(`${label} is not JSON-serializable`);
  }
  if (
    Buffer.byteLength(serialized, "utf8") >
    PLUGIN_AGENT_TOOL_PARAMETERS_MAX_BYTES
  ) {
    throw new Error(
      `${label} exceeds the ${PLUGIN_AGENT_TOOL_PARAMETERS_MAX_BYTES}-byte limit`,
    );
  }
  const parameters = JSON.parse(serialized) as Record<string, unknown>;
  if (parameters.type !== "object") {
    throw new Error(`${label} must have root type "object"`);
  }
  assertNoRecursiveJsonSchemaReferences(parameters, label);
  return parameters;
}

function normalizePluginAgentToolSelections(args: {
  knownIds: ReadonlySet<string>;
  pluginId: string;
  value: unknown;
}): {
  toolIds: string[];
  parameterOverrides: Map<string, Record<string, unknown>>;
} {
  if (!Array.isArray(args.value)) {
    throw new Error("configure() output.tools must be an array");
  }
  if (args.value.length > PLUGIN_AGENT_SELECTION_MAX_IDS) {
    throw new Error(
      `configure() output.tools exceeds the ${PLUGIN_AGENT_SELECTION_MAX_IDS}-id limit`,
    );
  }
  const toolIds: string[] = [];
  const parameterOverrides = new Map<string, Record<string, unknown>>();
  const seen = new Set<string>();
  for (let index = 0; index < args.value.length; index += 1) {
    const entry = args.value[index];
    let name: unknown;
    let parameters: Record<string, unknown> | null = null;
    if (typeof entry === "string") {
      name = entry;
    } else if (
      typeof entry === "object" &&
      entry !== null &&
      !Array.isArray(entry)
    ) {
      const typed = entry as Record<string, unknown>;
      const unknownKeys = Object.keys(typed)
        .filter((key) => !["name", "parameters"].includes(key))
        .sort();
      if (unknownKeys.length > 0) {
        throw new Error(
          `configure() output.tools[${index}] contains unknown field${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}`,
        );
      }
      name = typed.name;
      parameters = normalizePluginAgentToolParameters({
        index,
        value: typed.parameters,
      });
    } else {
      throw new Error(
        `configure() output.tools[${index}] must be a tool name or { name, parameters }`,
      );
    }
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(
        `configure() output.tools[${index}] must ${typeof entry === "string" ? "be" : "name"} a non-empty string`,
      );
    }
    if (seen.has(name)) {
      throw new Error(
        `configure() output.tools contains duplicate id ${JSON.stringify(name)}`,
      );
    }
    if (!args.knownIds.has(name)) {
      throw new Error(
        `configure() selected unknown tool id ${JSON.stringify(name)} owned by plugin ${JSON.stringify(args.pluginId)}`,
      );
    }
    seen.add(name);
    toolIds.push(name);
    if (parameters !== null) parameterOverrides.set(name, parameters);
  }
  return { toolIds, parameterOverrides };
}

function normalizePluginAgentSelectionIds(args: {
  knownIds: ReadonlySet<string>;
  pluginId: string;
  value: unknown;
}): string[] {
  if (!Array.isArray(args.value)) {
    throw new Error("configure() output.skills must be an array");
  }
  if (args.value.length > PLUGIN_AGENT_SELECTION_MAX_IDS) {
    throw new Error(
      `configure() output.skills exceeds the ${PLUGIN_AGENT_SELECTION_MAX_IDS}-id limit`,
    );
  }
  const selected: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < args.value.length; index += 1) {
    const id = args.value[index];
    if (typeof id !== "string" || id.length === 0) {
      throw new Error(
        `configure() output.skills[${index}] must be a non-empty string`,
      );
    }
    if (seen.has(id)) {
      throw new Error(
        `configure() output.skills contains duplicate id ${JSON.stringify(id)}`,
      );
    }
    if (!args.knownIds.has(id)) {
      throw new Error(
        `configure() selected unknown skill id ${JSON.stringify(id)} owned by plugin ${JSON.stringify(args.pluginId)}`,
      );
    }
    seen.add(id);
    selected.push(id);
  }
  return selected;
}

export function normalizePluginAgentConfiguration(args: {
  knownSkillIds: ReadonlySet<string>;
  knownToolIds: ReadonlySet<string>;
  pluginId: string;
  value: unknown;
}): {
  toolIds: string[];
  toolParameterOverrides: Map<string, Record<string, unknown>>;
  skillIds: string[];
  instructions: string | null;
} {
  if (
    typeof args.value !== "object" ||
    args.value === null ||
    Array.isArray(args.value)
  ) {
    throw new Error(
      "configure() must return { tools: string[], skills: string[], instructions?: string }",
    );
  }
  const output = args.value as Record<string, unknown>;
  const unknownKeys = Object.keys(output)
    .filter((key) => !["tools", "skills", "instructions"].includes(key))
    .sort();
  if (unknownKeys.length > 0) {
    throw new Error(
      `configure() output contains unknown field${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}`,
    );
  }
  if (
    output.instructions !== undefined &&
    typeof output.instructions !== "string"
  ) {
    throw new Error("configure() output.instructions must be a string");
  }
  const instructions =
    typeof output.instructions === "string" &&
    output.instructions.trim().length > 0
      ? sliceUtf16Head(
          output.instructions,
          PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS,
        )
      : null;
  const toolSelections = normalizePluginAgentToolSelections({
    knownIds: args.knownToolIds,
    pluginId: args.pluginId,
    value: output.tools,
  });
  return {
    toolIds: toolSelections.toolIds,
    toolParameterOverrides: toolSelections.parameterOverrides,
    skillIds: normalizePluginAgentSelectionIds({
      knownIds: args.knownSkillIds,
      pluginId: args.pluginId,
      value: output.skills,
    }),
    instructions,
  };
}

/** A contributed MCP server after validation: `url` is an absolute address, or
 * the server path of the contributing plugin's route. */
export interface NormalizedPluginMcpServer {
  name: string;
  url: string | { serverPath: string };
  headers: Record<string, string>;
}

/** Server path of a plugin's `bb.http.route` route. */
export function pluginHttpRouteServerPath(
  pluginId: string,
  route: string,
): string {
  return `/api/v1/plugins/${pluginId}/http${route}`;
}

function normalizePluginMcpServerHeaders(
  label: string,
  value: unknown,
  reserved: ReadonlySet<string>,
): Record<string, string> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label}.headers must be an object of strings`);
  }
  const entries = Object.entries(value);
  if (entries.length > PLUGIN_MCP_SERVER_HEADERS_MAX) {
    throw new Error(
      `${label}.headers exceeds the ${PLUGIN_MCP_SERVER_HEADERS_MAX}-header limit`,
    );
  }
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [name, headerValue] of entries) {
    const lower = name.toLowerCase();
    if (!HTTP_HEADER_NAME_PATTERN.test(name)) {
      throw new Error(
        `${label}.headers has an invalid header name ${JSON.stringify(name)}`,
      );
    }
    if (seen.has(lower)) {
      throw new Error(`${label}.headers names ${JSON.stringify(name)} twice`);
    }
    if (reserved.has(lower)) {
      throw new Error(
        `${label}.headers may not set ${JSON.stringify(name)}: bb sets it on requests to a plugin route`,
      );
    }
    if (
      typeof headerValue !== "string" ||
      headerValue.length > PLUGIN_MCP_SERVER_HEADER_VALUE_MAX_CHARS ||
      !HTTP_HEADER_VALUE_PATTERN.test(headerValue)
    ) {
      throw new Error(
        `${label}.headers[${JSON.stringify(name)}] must be a header value of at most ${PLUGIN_MCP_SERVER_HEADER_VALUE_MAX_CHARS} characters`,
      );
    }
    seen.add(lower);
    headers[name] = headerValue;
  }
  return headers;
}

/**
 * Validate what a plugin's `experimental_contributeMcpServers` callback
 * returned. `routePaths` are the paths the plugin registered with
 * `bb.http.route`. Throws on the first problem, so a malformed result
 * contributes nothing.
 */
export function normalizePluginMcpServers(args: {
  pluginId: string;
  routePaths: ReadonlySet<string>;
  value: unknown;
}): NormalizedPluginMcpServer[] {
  if (args.value === null) return [];
  if (!Array.isArray(args.value)) {
    throw new Error(
      "contributeMcpServers() must return an array of { name, route | url, headers? } or null",
    );
  }
  if (args.value.length > PLUGIN_MCP_SERVERS_MAX) {
    throw new Error(
      `contributeMcpServers() output exceeds the ${PLUGIN_MCP_SERVERS_MAX}-server limit`,
    );
  }
  const servers: NormalizedPluginMcpServer[] = [];
  const names = new Set<string>();
  for (let index = 0; index < args.value.length; index += 1) {
    const label = `contributeMcpServers() output[${index}]`;
    const entry: unknown = args.value[index];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`${label} must be an object`);
    }
    const unknownKeys = Object.keys(entry)
      .filter((key) => !["name", "route", "url", "headers"].includes(key))
      .sort();
    if (unknownKeys.length > 0) {
      throw new Error(
        `${label} contains unknown field${unknownKeys.length === 1 ? "" : "s"}: ${unknownKeys.join(", ")}`,
      );
    }
    const name: unknown = Reflect.get(entry, "name");
    const route: unknown = Reflect.get(entry, "route");
    const url: unknown = Reflect.get(entry, "url");
    if (
      typeof name !== "string" ||
      !PLUGIN_MCP_SERVER_NAME_PATTERN.test(name)
    ) {
      throw new Error(
        `${label}.name must be 1 to 64 characters of [a-zA-Z0-9_-]`,
      );
    }
    if (names.has(name)) {
      throw new Error(
        `contributeMcpServers() output names ${JSON.stringify(name)} twice`,
      );
    }
    if ((route === undefined) === (url === undefined)) {
      throw new Error(`${label} must have exactly one of route or url`);
    }
    if (route !== undefined) {
      if (
        typeof route !== "string" ||
        !route.startsWith("/") ||
        route.includes("#")
      ) {
        throw new Error(
          `${label}.route must be the path of one of this plugin's HTTP routes, such as "/mcp"`,
        );
      }
      const routePath = route.split("?", 1)[0] ?? route;
      if (!args.routePaths.has(routePath)) {
        throw new Error(
          `${label}.route ${JSON.stringify(routePath)} is not a route plugin ${JSON.stringify(args.pluginId)} registered with bb.http.route`,
        );
      }
      servers.push({
        name,
        url: { serverPath: pluginHttpRouteServerPath(args.pluginId, route) },
        headers: normalizePluginMcpServerHeaders(
          label,
          Reflect.get(entry, "headers"),
          PLUGIN_MCP_ROUTE_RESERVED_HEADERS,
        ),
      });
    } else {
      let parsed: URL | null = null;
      try {
        parsed = typeof url === "string" ? new URL(url) : null;
      } catch {
        parsed = null;
      }
      if (
        parsed === null ||
        (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
        parsed.username !== "" ||
        parsed.password !== ""
      ) {
        throw new Error(
          `${label}.url must be an absolute http or https address without credentials`,
        );
      }
      servers.push({
        name,
        url: parsed.href,
        headers: normalizePluginMcpServerHeaders(
          label,
          Reflect.get(entry, "headers"),
          new Set(),
        ),
      });
    }
    names.add(name);
  }
  return servers;
}

export const PLUGIN_AGENT_TOOL_SOURCE_MAX_TOOLS = 128;
const PLUGIN_AGENT_SOURCE_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/u;
const PLUGIN_AGENT_SOURCE_TOOL_DESCRIPTION_MAX_CHARS = 4096;
export const PLUGIN_AGENT_TOOL_SOURCE_MAX_NAMESPACES = 128;
export const PLUGIN_AGENT_SOURCE_NAMESPACE_DESCRIPTION_MAX_CHARS = 120;

/** A plugin's tool source after registration checks. */
export interface NormalizedPluginToolSource {
  list(context: PluginAgentConfigurationContext): unknown;
  execute: (
    name: string,
    params: unknown,
    ctx: PluginAgentToolContext,
  ) => PluginAgentToolResult | Promise<PluginAgentToolResult>;
  presentation: PluginRowPresentation | null;
}

/** Validate `bb.agents.experimental_registerToolSource`'s argument. */
export function normalizePluginToolSourceRegistration(args: {
  pluginId: string;
  declaredIconNames: ReadonlySet<string>;
  source: unknown;
}): NormalizedPluginToolSource {
  const { source } = args;
  if (typeof source !== "object" || source === null) {
    throw new Error(
      "experimental_registerToolSource requires { list(context), execute(name, params, ctx) }",
    );
  }
  const list: unknown = Reflect.get(source, "list");
  const execute: unknown = Reflect.get(source, "execute");
  if (typeof list !== "function" || typeof execute !== "function") {
    throw new Error(
      "experimental_registerToolSource requires { list(context), execute(name, params, ctx) }",
    );
  }
  const presentation = parsePluginRowPresentation(
    "tool source",
    Reflect.get(source, "presentation"),
  );
  if (presentation?.icon !== undefined) {
    const problem = undeclaredIconProblem(
      args.pluginId,
      args.declaredIconNames,
      presentation.icon.glyph,
    );
    if (problem !== null) {
      throw new Error(`tool source presentation.icon ${problem}`);
    }
  }
  return {
    list: (context) => Reflect.apply(list, source, [context]),
    execute: (name, params, ctx) =>
      Reflect.apply(execute, source, [name, params, ctx]),
    presentation,
  };
}

/** One tool a source listed, after validation. */
export interface NormalizedPluginSourceTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  namespace: string | null;
}

/** One namespace a source listed, after validation. */
export interface NormalizedPluginSourceToolNamespace {
  name: string;
  description: string;
}

export const PLUGIN_AGENT_SOURCE_RESERVED_NAMESPACES: readonly string[] = [
  "plugins",
];

function normalizePluginSourceToolNamespace(
  label: string,
  entry: unknown,
): NormalizedPluginSourceToolNamespace {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error(`${label} must be an object`);
  }
  const name: unknown = Reflect.get(entry, "name");
  const description: unknown = Reflect.get(entry, "description");
  if (
    typeof name !== "string" ||
    !PLUGIN_AGENT_SOURCE_TOOL_NAME_PATTERN.test(name)
  ) {
    throw new Error(
      `${label}.name must be 1 to 64 characters of [a-zA-Z0-9_-]`,
    );
  }
  if (PLUGIN_AGENT_SOURCE_RESERVED_NAMESPACES.includes(name)) {
    throw new Error(`${label}.name "${name}" is bb's own namespace`);
  }
  if (typeof description !== "string") {
    throw new Error(`${label}.description must be a string`);
  }
  const line = description.replace(/\s+/gu, " ").trim();
  return {
    name,
    description:
      line.length <= PLUGIN_AGENT_SOURCE_NAMESPACE_DESCRIPTION_MAX_CHARS
        ? line
        : `${line.slice(0, PLUGIN_AGENT_SOURCE_NAMESPACE_DESCRIPTION_MAX_CHARS - 1).trimEnd()}…`,
  };
}

function normalizePluginSourceTool(
  label: string,
  entry: unknown,
  namespaces: ReadonlySet<string>,
): NormalizedPluginSourceTool {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error(`${label} must be an object`);
  }
  const name: unknown = Reflect.get(entry, "name");
  const description: unknown = Reflect.get(entry, "description");
  const namespace: unknown = Reflect.get(entry, "namespace");
  if (
    typeof name !== "string" ||
    !PLUGIN_AGENT_SOURCE_TOOL_NAME_PATTERN.test(name)
  ) {
    throw new Error(
      `${label}.name must be 1 to 64 characters of [a-zA-Z0-9_-]`,
    );
  }
  if (RESERVED_AGENT_TOOL_NAMES.includes(name)) {
    throw new Error(`${label}.name "${name}" is a built-in bb tool`);
  }
  if (
    typeof description !== "string" ||
    description.trim().length === 0 ||
    description.length > PLUGIN_AGENT_SOURCE_TOOL_DESCRIPTION_MAX_CHARS
  ) {
    throw new Error(
      `${label}.description must be 1 to ${PLUGIN_AGENT_SOURCE_TOOL_DESCRIPTION_MAX_CHARS} characters`,
    );
  }
  if (
    namespace !== undefined &&
    (typeof namespace !== "string" || !namespaces.has(namespace))
  ) {
    throw new Error(
      `${label}.namespace must be the name of one of the listed namespaces`,
    );
  }
  const inputSchema = normalizeToolParametersSchema(
    `${label}.inputSchema`,
    Reflect.get(entry, "inputSchema"),
  );
  return {
    name,
    description,
    inputSchema,
    namespace: namespace ?? null,
  };
}

function compareSourceKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Validate what a tool source's `list` returned. A result that is not
 * `{ tools, namespaces? }` (or null) or has too many entries throws, so it
 * contributes nothing; an entry that breaks a rule or repeats a name is left
 * out and reported in `problems`. Namespaces come sorted by name and tools
 * by namespace, then name.
 */
export function normalizePluginSourceTools(value: unknown): {
  tools: NormalizedPluginSourceTool[];
  namespaces: NormalizedPluginSourceToolNamespace[];
  problems: string[];
} {
  if (value === null) return { tools: [], namespaces: [], problems: [] };
  const listedTools: unknown =
    typeof value === "object" && !Array.isArray(value)
      ? Reflect.get(value, "tools")
      : undefined;
  const listedNamespaces: unknown =
    typeof value === "object" && !Array.isArray(value)
      ? (Reflect.get(value, "namespaces") ?? [])
      : undefined;
  if (!Array.isArray(listedTools) || !Array.isArray(listedNamespaces)) {
    throw new Error(
      "tool source list() must return { tools: [{ name, description, inputSchema, namespace? }], namespaces?: [{ name, description }] } or null",
    );
  }
  if (listedTools.length > PLUGIN_AGENT_TOOL_SOURCE_MAX_TOOLS) {
    throw new Error(
      `tool source list() output exceeds the ${PLUGIN_AGENT_TOOL_SOURCE_MAX_TOOLS}-tool limit`,
    );
  }
  if (listedNamespaces.length > PLUGIN_AGENT_TOOL_SOURCE_MAX_NAMESPACES) {
    throw new Error(
      `tool source list() output exceeds the ${PLUGIN_AGENT_TOOL_SOURCE_MAX_NAMESPACES}-namespace limit`,
    );
  }
  const problems: string[] = [];
  const namespaces: NormalizedPluginSourceToolNamespace[] = [];
  const namespaceNames = new Set<string>();
  for (let index = 0; index < listedNamespaces.length; index += 1) {
    const label = `tool source list() output.namespaces[${index}]`;
    try {
      const namespace = normalizePluginSourceToolNamespace(
        label,
        listedNamespaces[index],
      );
      if (namespaceNames.has(namespace.name)) {
        throw new Error(`${label}.name "${namespace.name}" is listed twice`);
      }
      namespaceNames.add(namespace.name);
      namespaces.push(namespace);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  const tools: NormalizedPluginSourceTool[] = [];
  const names = new Set<string>();
  for (let index = 0; index < listedTools.length; index += 1) {
    const label = `tool source list() output.tools[${index}]`;
    try {
      const tool = normalizePluginSourceTool(
        label,
        listedTools[index],
        namespaceNames,
      );
      if (names.has(tool.name)) {
        throw new Error(`${label}.name "${tool.name}" is listed twice`);
      }
      names.add(tool.name);
      tools.push(tool);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  namespaces.sort((left, right) => compareSourceKeys(left.name, right.name));
  tools.sort(
    (left, right) =>
      compareSourceKeys(left.namespace ?? "", right.namespace ?? "") ||
      compareSourceKeys(left.name, right.name),
  );
  return { tools, namespaces, problems };
}

const rpcRefusalSchema = z.object({
  code: z.enum(["forbidden", "not_found", "conflict", "invalid"]),
  message: z.string(),
  issues: z
    .array(
      z.object({
        message: z.string(),
        path: z.array(z.union([z.string(), z.number()])).optional(),
      }),
    )
    .optional(),
});

export function readPluginRpcRefusal(error: unknown): PluginRpcError | null {
  if (
    typeof error !== "object" ||
    error === null ||
    Reflect.get(error, Symbol.for("@get-bb/plugin-sdk/rpc-refusal")) !== true
  )
    return null;
  const parsed = rpcRefusalSchema.safeParse(error);
  return parsed.success ? parsed.data : null;
}

export { describeRpcError, validateRpcValue } from "./rpc-validation.js";

export function normalizeRpcJsonResult(
  value: unknown,
  fail: (error: PluginRpcError) => never,
): JsonValue {
  const ancestors = new Set<object>();
  const pathSegments: (number | string)[] = [];

  function failAt(problem: string): never {
    let path = "$result";
    for (const segment of pathSegments) {
      path += typeof segment === "number" ? `[${segment}]` : `.${segment}`;
    }
    return fail({
      code: "non_json_result",
      message: `rpc result at ${path} ${problem}`,
    });
  }

  function visit(current: unknown): JsonValue {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return current;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        return failAt("contains a non-finite number");
      }
      return current;
    }
    if (typeof current !== "object") {
      return failAt(`is not a JSON value (${typeof current})`);
    }
    if (ancestors.has(current)) {
      return failAt("is cyclic");
    }
    ancestors.add(current);
    if (Array.isArray(current)) {
      const normalized = current.map((item: unknown, index) => {
        pathSegments.push(index);
        const child = visit(item);
        pathSegments.pop();
        return child;
      });
      ancestors.delete(current);
      return normalized;
    }
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) {
      return failAt("must be a plain JSON object");
    }
    if (Object.getOwnPropertySymbols(current).length > 0) {
      return failAt("contains a symbol key");
    }
    const normalized: Record<string, JsonValue> = {};
    for (const key of Object.keys(current)) {
      pathSegments.push(key);
      normalized[key] = visit(Reflect.get(current, key));
      pathSegments.pop();
    }
    ancestors.delete(current);
    return normalized;
  }

  return visit(value);
}

const serverCapabilities = new Set<string>([
  "@bb/realtime",
  "@bb/environmentProviders",
  "@bb/machineProviders",
  "@bb/http",
  "@bb/server",
  "@bb/machineEnvironment",
  "@bb/aiServices",
  "@bb/platform",
  "@bb/systemSettings",
  preferences,
  system,
  terminals,
  files,
  "@bb/mentions",
  "@bb/interactions",
  "@bb/sidebar",
  "@bb/dialogs",
  workspace,
  providers,
  agents,
  projects,
  environments,
  hosts,
  threads,
  ...Object.keys(decisionEvents).map((name) => "@bb/" + name),
  background,
  cli,
  legacy,
  logger,
  storage,
  settings,
]);
export function isServerCapability(key: string) {
  return serverCapabilities.has(key);
}
