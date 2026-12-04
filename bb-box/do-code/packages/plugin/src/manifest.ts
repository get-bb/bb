import { type Static, Type } from "typebox";
import { accept } from "./schema.ts";

/**
 * What a built-in feature says of itself: its id and name, what it does, which features it
 * cannot run without, and whether it is part of the core. It orders the features and names them
 * where the app lists what a thread's agent can do. Nothing is run to read it.
 */
export const Manifest = Type.Object({
  id: Type.String({ pattern: "^[a-z][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  /** The features this one needs, by id. */
  requires: Type.Optional(Type.Array(Type.String())),
  /** Part of what a deployment cannot do without, rather than a feature beside it. */
  core: Type.Optional(Type.Boolean()),
});

export type Manifest = Static<typeof Manifest>;

export function parseManifest(value: unknown): Manifest {
  const parsed = accept<Manifest>(Manifest, value);
  if (!parsed.ok)
    throw new Error(`The manifest is not valid: ${parsed.message}`);
  return parsed.value;
}

/** A feature as a deployment holds it: its manifest and the parts compiled in. */
export interface PluginDefinition {
  readonly manifest: Manifest;
  /** The server part, written against the trusted handle. */
  readonly server?: (bb: never) => void | Promise<void>;
  /**
   * The contracts this feature declares. Listed so that every place knows the feature's
   * operations, including places where its server part registers nothing.
   */
  readonly contracts?: readonly Readonly<
    Record<string, import("./contract.ts").ContractMember>
  >[];
  /**
   * Where its hooks stand: a `policy` feature's run outermost, before anyone else's, which is
   * what a guard needs.
   */
  readonly tier?: import("./kernel.ts").Tier;
}

export function definePlugin<
  Api extends import("./server-api.ts").ServerApi,
>(definition: {
  manifest: Manifest;
  server?: (bb: Api) => void | Promise<void>;
  contracts?: readonly Readonly<
    Record<string, import("./contract.ts").ContractMember>
  >[];
  tier?: import("./kernel.ts").Tier;
}): PluginDefinition {
  return {
    ...definition,
    manifest: parseManifest(definition.manifest),
  } as PluginDefinition;
}
