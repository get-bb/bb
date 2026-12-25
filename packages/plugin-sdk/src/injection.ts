export const legacy = "@bb/legacy";
export const logger = "@bb/logger";
export const storage = "@bb/storage";
export const settings = "@bb/settings";
export const environments = "@bb/environments";
export const projects = "@bb/projects";
export const agents = "@bb/agents";
export const providers = "@bb/providers";
export const workspace = "@bb/workspace";
export const files = "@bb/files";
export const terminals = "@bb/terminals";
export const system = "@bb/system";
export const preferences = "@bb/preferences";
export const hosts = "@bb/hosts";
export const threads = "@bb/threads";
export const testApply = Symbol.for("@get-bb/plugin-sdk/test-apply");
export const testProducts = Symbol.for("@get-bb/plugin-sdk/test-products");
export const testGraph = Symbol.for("@get-bb/plugin-sdk/test-graph");
export const background = "@bb/background";
export const cli = "@bb/cli";
export const slots = "@bb/slots";
export const paths = "@bb/paths";

import {
  ownedKey,
  type ServiceDefinition,
  type Namespaces,
} from "./service.js";
type Short<K> = K extends `@bb/${infer N}` ? N : never;
export type Grants<K extends string, S = never> =
  | readonly (Short<K> | S)[]
  | Readonly<Record<string, K | S>>;
type Name<D> = D extends ServiceDefinition
  ? D["key"] extends `${string}:${infer N}`
    ? N
    : never
  : D extends string
    ? D
    : never;
export type Named<I> = I extends readonly unknown[]
  ? {
      readonly [D in I[number] as Name<D>]: D extends string ? `@bb/${D}` : D;
    }
  : I;
export type Contracts<I> = {
  [
    A in keyof Named<I> as Named<I>[A] extends ServiceDefinition ? A : never
  ]: Extract<Named<I>[A], ServiceDefinition>;
};
export function declarations(
  input?:
    | readonly (string | ServiceDefinition)[]
    | Readonly<Record<string, string | ServiceDefinition>>,
  scope?: "server" | "app",
) {
  const inject: Record<string, string> = Object.create(null);
  const services: Record<string, ServiceDefinition> = Object.create(null);
  for (const [key, value] of Object.entries(input ?? {})) {
    const list = Array.isArray(input);
    const id =
      typeof value === "string"
        ? list
          ? "@bb/" + value
          : value
        : ownedKey(value, scope === "app");
    const alias = list
      ? typeof value === "string"
        ? value
        : id.slice(id.indexOf(":") + 1)
      : key;
    if (
      !alias ||
      (alias.includes("/") && scope !== "server") ||
      Object.hasOwn(inject, alias)
    )
      throw Error("Invalid injection: " + alias);
    inject[alias] = id;
    if (typeof value !== "string") services[alias] = value;
  }
  return {
    inject: Object.freeze(inject),
    services: Object.freeze(services) as Namespaces,
  };
}

export type Dependencies = Readonly<Record<string, string>>;
export type Bound<I, Services> = {
  readonly [
    K in keyof I as I[K] extends keyof Services ? K : never
  ]: Services[I[K] & keyof Services];
};

export function bind<
  T extends object,
  I extends Dependencies,
  S extends object,
>(
  ctx: T,
  inject: I,
  services: Partial<S>,
  lookup?: (key: string, alias: string) => unknown,
  skip?: string,
): T & Bound<I, S> {
  for (const [alias, key] of Object.entries(inject)) {
    if (alias.includes("/") || key === skip) continue;
    if (!alias.trim() || alias === "then" || alias in ctx)
      throw new Error("Reserved Context alias: " + alias);
    const value: unknown = Object.hasOwn(services, key)
      ? Reflect.get(services, key)
      : lookup?.(key, alias);
    if (value === undefined) throw new Error("Missing service: " + key);
    Object.defineProperty(ctx, alias, { value, enumerable: true });
  }
  return ctx as T & Bound<I, S>;
}
