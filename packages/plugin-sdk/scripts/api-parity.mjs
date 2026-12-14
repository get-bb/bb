import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as v from "valibot";
import { inspectSdk } from "./parity-surface.mjs";

const sdk = path.resolve(import.meta.dirname, "..");
const text = v.pipe(v.string(), v.trim(), v.nonEmpty());
const group = v.strictObject({
  area: text,
  disposition: v.picklist([
    "expose",
    "redesign",
    "consolidate",
    "retain",
    "review",
    "deprecate",
    "omit",
  ]),
  availability: v.picklist([
    "available",
    "partial",
    "in-review",
    "planned",
    "unmapped",
    "unchanged",
    "not-applicable",
  ]),
  implementation: v.optional(
    v.picklist(["adapter", "shared", "unchanged", "unknown"]),
    "unknown",
  ),
  tests: v.optional(v.array(text), []),
  note: v.optional(text),
  entries: v.pipe(
    v.array(v.union([text, v.strictTuple([text, text])])),
    v.minLength(1),
  ),
});

export function compare(surface, input) {
  const decisions = new Map();
  const targets = new Map(
    surface.filter((row) => row.preview).map((row) => [row.name, row]),
  );
  const issues = [];
  const parsed = v.safeParse(v.array(group), input, { abortEarly: true });
  if (!parsed.success) {
    const issue = parsed.issues[0];
    throw new Error(
      "Invalid parity decision at " +
        v.getDotPath(issue) +
        ": " +
        issue.message,
    );
  }
  for (const { entries, ...policy } of parsed.output) {
    for (const file of policy.tests) {
      if (
        !/^[\w/.-]+\.test\.[cm]?[jt]sx?$/u.test(file) ||
        file.includes("..") ||
        path.isAbsolute(file) ||
        !existsSync(path.join(sdk, file))
      )
        issues.push("Missing compatibility test: " + file);
    }
    for (const item of entries) {
      const [key, target] = typeof item === "string" ? [item, null] : item;
      if (decisions.has(key)) issues.push("Duplicate decision: " + key);
      const mapped = ["available", "partial"].includes(policy.availability);
      if (mapped) {
        if (!targets.has(target) || target === "./next#legacy")
          issues.push("Missing Next target for " + key + ": " + target);
        if (
          !policy.tests.length ||
          !["adapter", "shared"].includes(policy.implementation)
        )
          issues.push("Missing implementation or test evidence: " + key);
      }
      if (!mapped && policy.availability !== "in-review" && target)
        issues.push("Unexpected target: " + key);
      const expected = {
        retain: "unchanged",
        omit: "not-applicable",
        deprecate: "not-applicable",
        review: "unmapped",
      };
      if (
        (expected[policy.disposition] ?? null) !==
        (["unchanged", "not-applicable", "unmapped"].includes(
          policy.availability,
        )
          ? policy.availability
          : null)
      )
        issues.push("Inconsistent disposition: " + key);
      if (["omit", "deprecate"].includes(policy.disposition) && !policy.note)
        issues.push("Missing reason: " + key);
      if (policy.availability === "in-review" && (!target || !policy.note))
        issues.push("Missing proposed target or review: " + key);
      decisions.set(key, { ...policy, target });
    }
  }
  const rows = [];
  for (const {
    key,
    name,
    kind,
    preview,
    consumers,
    ambiguousConsumers,
  } of surface) {
    if (preview) continue;
    const policy = decisions.get(key);
    if (!policy) {
      issues.push("Unclassified: " + key);
      continue;
    }
    decisions.delete(key);
    const destination = targets.get(policy.target);
    rows.push({
      key,
      name,
      kind,
      experimental: /(^|[.#])experimental_/u.test(name),
      ...policy,
      targetDeclared: policy.target ? !!destination : null,
      compatibility: policy.tests.length ? "test-linked" : "unknown",
      consumers,
      targetConsumers: destination?.consumers ?? [],
      ambiguousConsumers,
    });
  }
  for (const key of decisions.keys()) issues.push("Stale decision: " + key);
  return { rows, issues };
}

export function inventory({ adoption = false, dispatch = false } = {}) {
  const surface = inspectSdk(sdk, { adoption, dispatch });
  const input = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "parity-decisions.json"),
      "utf8",
    ),
  );
  const { rows, issues } = compare(surface, input);
  return { rows, issues, preview: surface.filter((row) => row.preview) };
}
