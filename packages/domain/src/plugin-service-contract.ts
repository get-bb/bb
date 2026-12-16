import { z } from "zod";
import {
  jsonObjectSchema,
  canonicalPluginReadInput,
  type JsonValue,
} from "./json-value.js";

export const SERVICE_API_VERSION = "services.1";

const member = z.strictObject({
  kind: z.enum(["method", "state", "event", "hook", "slot", "local"]),
  user: z.literal(true).optional(),
  schema: jsonObjectSchema,
});

const contract = z.strictObject({
  id: z
    .string()
    .max(128)
    .regex(/^[a-z][a-z0-9]*(?:[-/][a-z][a-z0-9]*)*$/u),
  runtime: z.enum(["server", "app", "host"]),
  version: z.string().min(1).max(256),
  members: z
    .record(
      z
        .string()
        .regex(/^[a-z][a-zA-Z0-9]*$/u)
        .refine(
          (name) => name !== "then" && !Object.hasOwn(Object.prototype, name),
        ),
      member,
    )
    .refine(
      (members) => Object.keys(members).length > 0,
      "Expected service members",
    ),
});

const requirement = z.strictObject({
  contract,
  range: z.string().min(1).max(256),
});

const settingBase = {
  label: z.string().min(1),
  description: z.string().min(1).optional(),
  required: z.literal(true).optional(),
  restart: z.literal(true).optional(),
};
const integerRange = z
  .strictObject({ min: z.int(), max: z.int() })
  .refine((range) => range.min <= range.max, "Integer range must be ordered");

export function integerSettingError(
  field: { label: string; integer?: z.infer<typeof integerRange> },
  value: number,
) {
  const { integer, label } = field;
  if (!integer) return;
  if (!Number.isSafeInteger(value)) return label + " must be a whole number";
  if (value < integer.min || value > integer.max)
    return `${label} must be from ${integer.min} through ${integer.max}`;
}

const setting = z.discriminatedUnion("type", [
  z
    .strictObject({
      ...settingBase,
      type: z.literal("number"),
      default: z.number().finite().optional(),
      integer: integerRange.optional(),
    })
    .refine(
      (field) =>
        field.default === undefined ||
        !integerSettingError(field, field.default),
      "Number default must satisfy its integer limits",
    ),
  z.strictObject({
    ...settingBase,
    type: z.literal("string"),
    default: z.string().optional(),
  }),
  z
    .strictObject({
      ...settingBase,
      type: z.literal("select"),
      options: z
        .array(z.string().refine((value) => value.trim().length > 0))
        .min(1)
        .refine(
          (values) => new Set(values).size === values.length,
          "Select options must be unique",
        ),
      default: z.string().optional(),
    })
    .refine(
      (field) =>
        field.default === undefined || field.options.includes(field.default),
      "Select default must be one of its options",
    ),
  z.strictObject({
    ...settingBase,
    type: z.literal("boolean"),
    default: z.boolean().optional(),
  }),
]);
const settingKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/u)
  .refine((key) => key !== "onChange" && !Object.hasOwn(Object.prototype, key));

export const pluginServiceManifestSchema = z.strictObject({
  settings: z.record(settingKey, setting).optional(),
  format: z.literal(1),
  inject: z.array(requirement),
  optional: z.array(requirement),
  provides: z.array(contract),
});

export const serverServiceDeclarationSchema = z
  .object({
    serviceManifest: pluginServiceManifestSchema,
    v1Owner: z.literal(true).optional(),
  })
  .refine(
    ({ serviceManifest: manifest, v1Owner }) =>
      !v1Owner ||
      (!manifest.settings &&
        !manifest.inject.length &&
        !manifest.optional.length &&
        manifest.provides.length > 0 &&
        manifest.provides.every(
          (contract) =>
            contract.runtime === "server" &&
            Object.values(contract.members).every(
              (member) =>
                member.kind === "method" ||
                member.kind === "state" ||
                member.kind === "event",
            ),
        )),
    "A V1 owner can only provide server methods, state and events",
  );

export const appServiceDeclarationSchema = z
  .object({
    serviceManifest: pluginServiceManifestSchema,
    v1Owner: z.literal(true).optional(),
  })
  .refine(
    ({ serviceManifest: manifest }) =>
      !manifest.settings &&
      manifest.provides.every((contract) => contract.runtime === "app") &&
      [...manifest.inject, ...manifest.optional].every(
        ({ contract }) => contract.runtime !== "host",
      ),
    "App entries can offer app services and consume app or server services without settings",
  )
  .refine(
    ({ serviceManifest: manifest, v1Owner }) =>
      !v1Owner ||
      (!manifest.inject.length &&
        !manifest.optional.length &&
        manifest.provides.length > 0 &&
        manifest.provides.every((contract) =>
          Object.values(contract.members).every(
            (member) => member.kind === "slot",
          ),
        )),
    "A V1 app owner can only provide slots",
  );

export type AppServiceDeclaration = z.infer<typeof appServiceDeclarationSchema>;

const workerPaths = {
  contract: {
    id: "storage/paths",
    runtime: "host",
    version: "1.0.0",
    members: {
      data: { kind: "local", schema: {} },
      temp: { kind: "local", schema: {} },
    },
  },
  range: "^1.0.0",
};

export const machineServiceManifestSchema = pluginServiceManifestSchema.refine(
  (manifest) =>
    (manifest.inject.length === 0 ||
      (manifest.inject.length === 1 &&
        sameServiceData(workerPaths, manifest.inject[0]))) &&
    !manifest.optional.length &&
    !manifest.settings &&
    manifest.provides.length > 0 &&
    manifest.provides.every(
      (service) =>
        service.runtime === "host" &&
        Object.values(service.members).some(
          (member) => member.kind === "method" || member.kind === "state",
        ) &&
        Object.values(service.members).every(
          (member) =>
            !member.user &&
            (["method", "state"].includes(member.kind) ||
              (member.kind === "event" &&
                Object.keys(member.schema).length === 1 &&
                jsonObjectSchema.safeParse(member.schema.input).success)),
        ),
    ),
  "Expected machine methods or state with declared events and only worker-local imports",
);

export type PluginServiceManifest = z.infer<typeof pluginServiceManifestSchema>;
export type PluginServiceContract = z.infer<typeof contract>;
export type PluginServiceRequirement = z.infer<typeof requirement>;

export function sameServiceData(a: JsonValue, b: JsonValue | undefined) {
  return (
    b !== undefined &&
    canonicalPluginReadInput(a) === canonicalPluginReadInput(b)
  );
}
