export function compareCoverage(base, rows) {
  const issues = [];
  const current = new Map(rows.map((row) => [row.key, row]));
  for (const group of base) {
    for (const item of group.entries) {
      const key = typeof item === "string" ? item : item[0];
      const row = current.get(key);
      if (!row) {
        issues.push("Removed stable declaration: " + key);
        continue;
      }
      if (
        (group.availability === "available" &&
          row.availability !== "available") ||
        (group.availability === "partial" &&
          !["available", "partial"].includes(row.availability))
      ) {
        issues.push(
          "Lost coverage: " +
            key +
            " (" +
            group.availability +
            " -> " +
            row.availability +
            ")",
        );
      }
      if (group.implementation === "shared" && row.implementation !== "shared")
        issues.push("Lost shared implementation: " + key);
      for (const file of group.tests ?? []) {
        if (!row.tests.includes(file))
          issues.push("Lost test link: " + key + " -> " + file);
      }
    }
  }
  return issues;
}

export function checkAdoptionAssignments(assignments, entries) {
  const expected = new Set(
    entries.map((entry) => entry.package + ":" + entry.runtime),
  );
  if (expected.size !== entries.length)
    throw Error("Duplicate stock package and runtime");
  const tracked = new Set();
  const issues = [];
  for (const [task, keys] of Object.entries(assignments)) {
    if (!/^BB-[1-9][0-9]*$/u.test(task) || !Array.isArray(keys) || !keys.length)
      throw Error("Invalid adoption task: " + task);
    for (const key of keys) {
      if (tracked.has(key)) issues.push("Duplicate adoption entry: " + key);
      if (!expected.has(key))
        issues.push("Stale adoption entry: " + key + " (" + task + ")");
      tracked.add(key);
    }
  }
  for (const key of expected)
    if (!tracked.has(key)) issues.push("Missing adoption task: " + key);
  return issues;
}

export function compareEntries(base, entries) {
  const issues = [];
  const identity = (entry) => entry.package + ":" + entry.runtime;
  const before = new Map(base.map((entry) => [identity(entry), entry]));
  const after = new Map(entries.map((entry) => [identity(entry), entry]));
  if (before.size !== base.length || after.size !== entries.length)
    throw Error("Duplicate plugin package and runtime");
  const next = "context-preview.1";
  for (const [key, entry] of before) {
    if (entry.kind === next && after.get(key)?.kind !== next)
      issues.push("Lost Next entry: " + key + " (" + entry.path + ")");
  }
  for (const [key, entry] of after) {
    const prior = before.get(key);
    if (entry.kind === "legacy") continue;
    if (entry.kind !== next || typeof entry.usesLegacy !== "boolean") {
      issues.push("Cannot verify grants: " + entry.path);
    } else if (
      entry.usesLegacy &&
      !(prior?.kind === next && prior.usesLegacy)
    ) {
      issues.push("New legacy grant: " + entry.path);
    }
  }
  return issues;
}

export function compareSurface(budgets, bytes, preview) {
  const issues = [];
  const remaining = new Set(
    preview.filter((row) => row.kind === "value").map((row) => row.name),
  );
  for (const [entry, { maxBytes, values }] of Object.entries(budgets)) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
      throw Error("Invalid byte budget: " + entry);
    if (!bytes.has(entry)) issues.push("Missing Next entry: " + entry);
    else if (bytes.get(entry) > maxBytes)
      issues.push(
        entry + " runtime bytes: " + bytes.get(entry) + " > " + maxBytes,
      );
    for (const value of values) {
      const name = entry + "#" + value;
      if (!remaining.delete(name)) issues.push("Missing Next value: " + name);
    }
  }
  for (const entry of bytes.keys())
    if (!Object.hasOwn(budgets, entry))
      issues.push("Unbudgeted Next entry: " + entry);
  for (const name of remaining) issues.push("New Next value: " + name);
  return issues;
}
