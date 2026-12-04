// What the secret card sends: a value for every variable a request asks for.

/** Every value by its name, trimmed; null while one is blank. */
export function typedSecrets(
  names: ReadonlyArray<string>,
  typed: Readonly<Record<string, string>>,
): Record<string, string> | null {
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = (typed[name] ?? "").trim();
    if (value === "") return null;
    values[name] = value;
  }
  return values;
}
