function copy(label: string, path: string, value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value))
    return Object.freeze(
      value.map((item, index) => copy(label, `${path}[${index}]`, item)),
    );
  if (typeof value === "object") {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype)
      return Object.freeze(
        Object.fromEntries(
          Object.entries(value).flatMap(([key, item]) =>
            item === undefined
              ? []
              : [[key, copy(label, `${path}.${key}`, item)]],
          ),
        ),
      );
  }
  throw new Error(
    `${label}: ${path} must be plain data. Put anything that runs in the component.`,
  );
}

/** A frozen copy of an entry's data, so that no code of one plugin runs in another. */
export function plainData(label: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${label} needs data`);
  return copy(label, "data", value);
}
