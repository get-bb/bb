import { expect, it } from "vitest";
import { CLAIMED_FILENAMES, languageForPath } from "./languages.js";

it("claims file names in the lowercase form bb matches", () => {
  expect(CLAIMED_FILENAMES).toEqual([
    "dockerfile",
    "dockerfile.*",
    ".env",
    ".env.*",
  ]);
});

it.each([
  ["services/.env", "shell"],
  ["services/.env.local", "shell"],
  ["services/.ENV.Production", "shell"],
  ["images/Dockerfile", "dockerfile"],
  ["images/DOCKERFILE", "dockerfile"],
  ["images/Dockerfile.dev", "dockerfile"],
  ["services/tool.env", "shell"],
  ["services/.eslintrc.json", "json"],
  ["services/.envrc", "plaintext"],
  ["services/Makefile", "plaintext"],
])("highlights %s as %s", (path, language) => {
  expect(languageForPath(path)).toBe(language);
});
