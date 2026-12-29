import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rules } from "../../../scripts/oxlint-plugin.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));

function reported(file, id) {
  const messages = [];
  const visitors = rules["no-copied-contract"].create({
    filename: root + file,
    report: ({ message }) => messages.push(message),
  });
  visitors.CallExpression?.({
    callee: { type: "Identifier", name: "defineService" },
    arguments: [{ type: "Literal", value: id }],
  });
  return messages;
}

describe("bb/no-copied-contract", () => {
  it("reports a contract of another plugin", () => {
    expect(reported("plugins/conductor/app.tsx", "bb--git")).toEqual([
      expect.stringContaining('"bb--git" belongs to another plugin'),
    ]);
  });

  it.each([
    ["plugins/git/contract.ts", "bb--git"],
    ["plugins/git/contract.ts", "bb--git/diff"],
    ["plugins/github-star/contract.ts", "github-star"],
    ["plugins/conductor/app.test.tsx", "bb--git"],
    ["packages/plugin/src/example.ts", "notes"],
  ])("allows %s to define %s", (file, id) => {
    expect(reported(file, id)).toEqual([]);
  });
});
