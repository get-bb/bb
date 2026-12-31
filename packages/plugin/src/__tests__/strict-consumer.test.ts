import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));

it("ships types that a strict plugin can compile against", () => {
  const program = ts.createProgram(
    [file("./samples/consumer.tsx"), file("./contract-usage.tsx")],
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: false,
      noEmit: true,
      types: [],
    },
  );
  const read = program
    .getSourceFiles()
    .map(({ fileName }) => fileName.replaceAll("\\", "/"));
  for (const entry of ["index", "server", "app", "host"])
    expect(read).toContainEqual(
      expect.stringMatching(new RegExp("/plugin/dist/" + entry + "\\.d\\.ts$")),
    );
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map(
        ({ file, messageText }) =>
          (file?.fileName ?? "") +
          ": " +
          ts.flattenDiagnosticMessageText(messageText, "\n"),
      ),
  ).toEqual([]);
}, 60_000);
