import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isMap, isSeq, parseDocument } from "yaml";

it("keeps the bug report comparison field Markdown- and attachment-enabled", () => {
  const template = new URL(
    "../../../.github/ISSUE_TEMPLATE/bug.yml",
    import.meta.url,
  );
  const doc = parseDocument(readFileSync(template, "utf8"));
  expect(doc.errors).toEqual([]);

  const body = doc.get("body");
  if (!isSeq(body)) throw new Error("Missing bug report form body");
  const field = body.items.find(
    (item) => isMap(item) && item.get("id") === "expected-actual",
  );
  if (!isMap(field)) throw new Error("Missing comparison field");

  expect(field.get("type")).toBe("textarea");
  expect(field.getIn(["attributes", "render"])).toBeUndefined();
});
