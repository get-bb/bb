import { expect, it } from "vitest";
import { parseSkillsPage } from "./routes";

it.each([
  "registry/owner%2Frepo%2Fuseful%20skill",
  "registry/owner/repo/useful%20skill",
])("reads the complete registry id from %s", (path) => {
  expect(parseSkillsPage(path)).toEqual({
    kind: "registry",
    id: "owner/repo/useful skill",
  });
});
it("decodes an id only once and keeps local names separate from collections", () => {
  expect(parseSkillsPage("skill/registry")).toEqual({
    kind: "skill",
    id: "registry",
  });
  expect(parseSkillsPage("skill/one%252Ftwo")).toEqual({
    kind: "skill",
    id: "one%2Ftwo",
  });
});
it.each(["registry/%", "skill/", "garbage"])(
  "rejects an invalid path (%s)",
  (path) => {
    expect(parseSkillsPage(path)).toEqual({ kind: "not-found" });
  },
);
