import { describe, expect, it } from "vitest";
import { SHELL_DOCUMENT_FIXTURES } from "../src/routes/shell-route-fixtures.js";
import {
  canonicalRequestPath,
  classifyShellDocument,
} from "../src/routes/shell-routes.js";

describe("classifyShellDocument", () => {
  it.each(SHELL_DOCUMENT_FIXTURES)(
    "classifies $href as $expected",
    ({ href, serverUrl, canonical, expected }) => {
      expect(classifyShellDocument(href, serverUrl)).toBe(expected);
      if (canonical !== null) {
        expect(canonicalRequestPath(new URL(href).href)).toBe(canonical);
      }
    },
  );
});
