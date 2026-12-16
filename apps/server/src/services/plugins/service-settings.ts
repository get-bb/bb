import { type DbConnection, setPluginSettingsValues } from "@bb/db";
import {
  integerSettingError,
  type PluginServiceManifest,
} from "@bb/domain/plugin-service-contract";
import type { PluginSettingValue } from "@get-bb/plugin-sdk";
import { validateSettingsUpdate } from "@get-bb/plugin-sdk/internal/host-policy";
import {
  PluginSettingsValidationError,
  readPluginSettingsValuesSync,
  type PluginSettingsView,
} from "./plugin-settings.js";

type Descriptors = NonNullable<PluginServiceManifest["settings"]>;
export type Values = Readonly<Record<string, PluginSettingValue | undefined>>;

function missing(value: unknown) {
  return value === undefined || (typeof value === "string" && !value.trim());
}

export class ServiceSettings {
  readonly values: Values;
  readonly required?: string;

  constructor(
    private readonly db: DbConnection,
    private readonly pluginId: string,
    private readonly schema: Descriptors,
    values?: Values,
  ) {
    this.values = Object.freeze(
      values ??
        readPluginSettingsValuesSync({ db, pluginId, descriptors: schema }),
    );
    this.required = Object.keys(schema).find((key) => {
      const field = schema[key];
      const value = this.values[key];
      return (
        (field.required && missing(value)) ||
        (field.type === "number" &&
          typeof value === "number" &&
          integerSettingError(field, value) !== undefined)
      );
    });
  }

  view(): PluginSettingsView {
    return {
      schema: Object.fromEntries(
        Object.entries(this.schema).map(
          ([key, { required, restart, ...field }]) => {
            const integer = field.type === "number" ? field.integer : undefined;
            if (field.type === "number") delete field.integer;
            const description = [
              field.description,
              integer &&
                `Whole number from ${integer.min} through ${integer.max}.`,
              required && "Required.",
              restart && "Changing this setting restarts the plugin.",
            ]
              .filter(Boolean)
              .join(" ");
            return [key, { ...field, ...(description ? { description } : {}) }];
          },
        ),
      ),
      values: Object.fromEntries(
        Object.entries(this.values).filter(([, value]) => value !== undefined),
      ),
    };
  }

  stage(patch: Record<string, unknown>) {
    const errors = validateSettingsUpdate(this.schema, patch);
    if (errors.length)
      throw new PluginSettingsValidationError(errors.join("; "));
    const values = { ...this.values };
    const rows: Record<string, string | null> = {};
    let restart = false;
    for (const [key, value] of Object.entries(patch)) {
      const descriptor = this.schema[key];
      if (
        value !== null &&
        typeof value !== "number" &&
        typeof value !== "string" &&
        typeof value !== "boolean"
      )
        throw new PluginSettingsValidationError("Invalid setting: " + key);
      if (descriptor.type === "number" && typeof value === "number") {
        const error = integerSettingError(descriptor, value);
        if (error) throw new PluginSettingsValidationError(error);
      }
      const effective = value ?? descriptor.default;
      if (descriptor.required && missing(effective))
        throw new PluginSettingsValidationError("Required setting: " + key);
      if (effective !== values[key] && descriptor.restart) restart = true;
      values[key] = effective;
      rows[key] = value === null ? null : JSON.stringify(value);
    }
    const changed = Object.keys(rows).some(
      (key) => values[key] !== this.values[key],
    );
    return {
      next: new ServiceSettings(this.db, this.pluginId, this.schema, values),
      changed,
      restart,
      commit: () => setPluginSettingsValues(this.db, this.pluginId, rows),
    };
  }
}
