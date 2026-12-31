type PlainName<K> = K extends `experimental_${infer Name}` ? Name : K;
/** The same fields without "experimental_" in their names. */
export type Plain<T> = T extends object
  ? { [K in keyof T as PlainName<K>]: T[K] }
  : T;
type PreviewFields<T> = {
  [K in keyof T as K extends `experimental_${infer Name}` ? Name : never]: T[K];
};

const preview = "experimental_";
/**
 * What bb gives to a plugin: each "experimental_" field a second time under its
 * plain name. The old API documents the first, and the new one the second.
 */
export function withPlainNames<T extends object>(
  value: T,
): T & PreviewFields<T> {
  const both = Object.fromEntries<unknown>(Object.entries(value));
  for (const [name, field] of Object.entries(value))
    if (name.startsWith(preview)) both[name.slice(preview.length)] = field;
  return both as T & PreviewFields<T>;
}

/** What a plugin gives to bb: the listed fields under the names that bb reads. */
export function withPreviewNames(
  value: object,
  names: readonly string[],
): object {
  const next: Record<string, unknown> = { ...value };
  for (const name of names) {
    if (!(name in next)) continue;
    next[preview + name] = next[name];
    delete next[name];
  }
  return next;
}
