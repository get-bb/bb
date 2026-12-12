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
export const background = "@bb/background";
export const cli = "@bb/cli";
export const slots = "@bb/slots";
export const paths = "@bb/paths";

export type Dependencies = Readonly<Record<string, string>>;
export type Bound<I extends Dependencies, Services> = {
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
  lookup?: (key: string) => unknown,
  skip?: string,
): T & Bound<I, S> {
  for (const [alias, key] of Object.entries(inject)) {
    if (key === skip && skip !== undefined) continue;
    if (!alias.trim() || alias === "then" || alias in ctx)
      throw new Error("Reserved Context alias: " + alias);
    const value: unknown = Object.hasOwn(services, key)
      ? Reflect.get(services, key)
      : lookup?.(key);
    if (value === undefined) throw new Error("Missing service: " + key);
    Object.defineProperty(ctx, alias, { value, enumerable: true });
  }
  return ctx as T & Bound<I, S>;
}
