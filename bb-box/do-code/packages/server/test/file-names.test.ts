import { describe, expect, it } from "vitest";
import {
  cleanFileName,
  contentDisposition,
  MAX_FILE_NAME_CHARS,
  nameToSave,
} from "../src/file-names.ts";

describe("a file's name, to save it under", () => {
  it("keeps only a name: no folder, nothing unseen, no dot or space at either end", () => {
    expect(cleanFileName("../Résumé notes/plan.txt")).toBe(
      "Résumé notes_plan.txt",
    );
    expect(cleanFileName("C:\\Users\\ada\\a.png")).toBe("C:_Users_ada_a.png");
    expect(cleanFileName("a\u0000b\nc\td.txt")).toBe("ab c d.txt");
    // Turned around, it would read as a picture.
    expect(cleanFileName("invoice\u202egnp.exe")).toBe("invoicegnp.exe");
    expect(cleanFileName("  .hidden  ")).toBe("hidden");
    expect(cleanFileName("e\u0301t\u00e9.md")).toBe("\u00e9t\u00e9.md");
    for (const nothing of ["", "...", " . ", "\u0007"]) {
      expect(cleanFileName(nothing)).toBeUndefined();
    }
  });

  it("is cut to at most 200 characters, its extension kept", () => {
    const long = `${"ä".repeat(300)}.pdf`;
    const cut = cleanFileName(long)!;
    expect(Array.from(cut)).toHaveLength(MAX_FILE_NAME_CHARS);
    expect(cut.endsWith("ää.pdf")).toBe(true);
    expect(Array.from(cleanFileName("x".repeat(250))!)).toHaveLength(
      MAX_FILE_NAME_CHARS,
    );
  });

  it("is made up from what the file is where it has none", () => {
    expect(nameToSave(undefined, "file", "text/plain")).toBe("file.txt");
    expect(nameToSave(undefined, "picture", "image/jpeg")).toBe("picture.jpg");
    expect(nameToSave(undefined, "picture-2", "image/png")).toBe(
      "picture-2.png",
    );
    expect(nameToSave(undefined, "file", "image/svg+xml")).toBe("file.svg");
    expect(nameToSave(undefined, "file", "application/octet-stream")).toBe(
      "file",
    );
    expect(nameToSave(undefined, "file", "application/vnd.ms-excel")).toBe(
      "file",
    );
    expect(nameToSave("../", "file", "application/pdf")).toBe("file.pdf");
    expect(nameToSave("notes.md", "file", "text/plain")).toBe("notes.md");
  });

  it("is sent as itself, and as plain ASCII for whatever cannot read that", () => {
    expect(contentDisposition("attachment", "Résumé notes_plan.txt")).toBe(
      `attachment; filename="R_sum_ notes_plan.txt"; filename*=UTF-8''R%C3%A9sum%C3%A9%20notes_plan.txt`,
    );
    expect(contentDisposition("inline", `say "hi" (100%)*'.txt`)).toBe(
      `inline; filename="say _hi_ (100_)*'.txt"; filename*=UTF-8''say%20%22hi%22%20%28100%25%29%2A%27.txt`,
    );
  });
});
