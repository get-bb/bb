import type { Plain } from "@get-bb/plugin-sdk/internal/plain-names";

const preview = "experimental_";
/** A copy without preview names, at any depth. Also a method that a log names. */
export function plainCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainCopy);
  if (
    typeof value !== "object" ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, field]) => [
      name.replace(preview, ""),
      name === "method" && typeof field === "string"
        ? field.replace(preview, "")
        : plainCopy(field),
    ]),
  );
}

/** Give each preview field a second, plain name on the same object, which stays live. */
export function plainView<T extends object>(target: T): Plain<T> {
  for (const name of Object.keys(target)) {
    if (!name.startsWith(preview)) continue;
    Object.defineProperty(target, name.slice(preview.length), {
      configurable: true,
      enumerable: true,
      get: () => Reflect.get(target, name) as unknown,
    });
  }
  return target as unknown as Plain<T>;
}
