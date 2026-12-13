import { expect, it } from "vitest";
import { queryInSqliteVariableBatches } from "../../src/data/sqlite-variable-batches.js";

it("combines large one-to-many results in deduplicated batch order", () => {
  const children = Array.from({ length: 150_000 }, (_, i) => i);
  const rows = queryInSqliteVariableBatches({
    values: ["parent", "parent", "other"],
    dedupeKey: (value) => value,
    fixedVariableCount: 0,
    variableCountPerValue: 1,
    maximumValueCount: 1,
    queryBatch: ([id]) => (id === "parent" ? children : [-1]),
  });
  expect(rows).toHaveLength(children.length + 1);
  expect(rows[0]).toBe(0);
  expect(rows.slice(-2)).toEqual([149_999, -1]);
});
