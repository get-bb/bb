import { expect, it } from "vitest";
import { CLAIMED_EXTENSIONS, languageForPath } from "./languages.js";

it("claims both file kinds", () => {
  expect(CLAIMED_EXTENSIONS).toEqual(
    expect.arrayContaining(["env", "dockerfile"]),
  );
});

it.each([
  ["services/.env", "shell"],
  ["images/Dockerfile", "dockerfile"],
  ["images/DOCKERFILE", "dockerfile"],
  ["services/.eslintrc.json", "json"],
  ["services/tool.env", "shell"],
  ["images/example.dockerfile", "dockerfile"],
  ["services/.env.local", "plaintext"],
  ["services/Makefile", "plaintext"],
  ["services/json", "plaintext"],
  ["images/Dockerfile.", "plaintext"],
])("selects %s's language", (path, language) => {
  expect(languageForPath(path)).toBe(language);
});
