interface SourceToken {
  kind: "identifier" | "punctuation" | "string";
  value: string;
}

function isIdentifierCode(code: number): boolean {
  return (
    (code >= "A".charCodeAt(0) && code <= "Z".charCodeAt(0)) ||
    (code >= "a".charCodeAt(0) && code <= "z".charCodeAt(0)) ||
    (code >= "0".charCodeAt(0) && code <= "9".charCodeAt(0)) ||
    code === "_".charCodeAt(0) ||
    code === "$".charCodeAt(0)
  );
}

function scanTokens(
  source: string,
  visit: (kind: SourceToken["kind"], value: string) => void,
): void {
  let index = 0;
  while (index < source.length) {
    const code = source.charCodeAt(index);
    const character = source[index] ?? "";
    if (
      code === 32 ||
      (code >= 9 && code <= 13) ||
      (code >= 128 && /\s/u.test(character))
    ) {
      index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      index = source.indexOf("\n", index + 2);
      if (index === -1) break;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }
    if (character === '"' || character === "'") {
      const quote = character;
      index += 1;
      let start = index;
      let value = "";
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\") {
          value += source.slice(start, index) + (source[index + 1] ?? "");
          index += 2;
          start = index;
        } else index += 1;
      }
      visit("string", value + source.slice(start, index));
      if (index < source.length) index += 1;
      continue;
    }
    if (character === "`") {
      index += 1;
      while (index < source.length) {
        const next = source[index] ?? "";
        if (next === "\\") index += 2;
        else if (next === "`") {
          index += 1;
          break;
        } else index += 1;
      }
      continue;
    }
    if (isIdentifierCode(code)) {
      const start = index;
      index += 1;
      while (isIdentifierCode(source.charCodeAt(index))) index += 1;
      visit("identifier", source.slice(start, index));
      continue;
    }
    visit("punctuation", character);
    index += 1;
  }
}

function isImportContext(
  previous: string | undefined,
  before: string | undefined,
): boolean {
  return (
    previous === "from" ||
    previous === "import" ||
    (previous === "(" && (before === "import" || before === "require"))
  );
}

export function sourceImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  let previous: string | undefined;
  let before: string | undefined;
  scanTokens(source, (kind, value) => {
    if (kind === "string" && isImportContext(previous, before))
      specifiers.push(value);
    before = previous;
    previous = value;
  });
  return specifiers;
}

interface SourceImport {
  specifier: string;
  fromClause: boolean;
  names: string[];
}

export function sourceImports(source: string): SourceImport[] {
  const tokens: SourceToken[] = [];
  scanTokens(source, (kind, value) => tokens.push({ kind, value }));
  const imports: SourceImport[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== "string") continue;
    const previous = tokens[index - 1]?.value;
    if (isImportContext(previous, tokens[index - 2]?.value)) {
      imports.push({
        specifier: token.value,
        fromClause: previous === "from",
        names: importedNames(tokens, index),
      });
    }
  }
  return imports;
}

function importedNames(tokens: SourceToken[], index: number): string[] {
  if (tokens[index - 1]?.value !== "from") {
    const next = tokens[index + 1]?.value;
    return tokens[index - 1]?.value === "import" || next === ")" || next === ","
      ? ["*"]
      : [];
  }
  let start = index - 2;
  while (start >= 0) {
    const candidate = tokens[start];
    if (
      candidate?.kind === "identifier" &&
      (candidate.value === "import" || candidate.value === "export")
    ) {
      break;
    }
    start -= 1;
  }
  if (start < 0) return [];
  const clause = tokens.slice(start + 1, index - 1);
  if (
    clause[0]?.kind === "identifier" &&
    clause[0].value === "type" &&
    clause.length > 1 &&
    clause[1]?.value !== ","
  ) {
    return [];
  }
  const names: string[] = [];
  let braceDepth = 0;
  let entry: SourceToken[] = [];
  let previousTopLevel: SourceToken | undefined;
  const flushEntry = () => {
    const first = entry[0];
    if (first !== undefined) {
      const typeOnly =
        first.kind === "identifier" &&
        first.value === "type" &&
        entry.length > 1 &&
        entry[1]?.value !== "as";
      if (!typeOnly) names.push(first.value);
    }
    entry = [];
  };
  for (const item of clause) {
    if (item.kind === "punctuation" && item.value === "{") {
      braceDepth += 1;
      continue;
    }
    if (item.kind === "punctuation" && item.value === "}") {
      flushEntry();
      braceDepth -= 1;
      continue;
    }
    if (item.kind === "punctuation" && item.value === ",") {
      if (braceDepth > 0) flushEntry();
      continue;
    }
    if (braceDepth > 0) {
      entry.push(item);
      continue;
    }
    if (item.kind === "punctuation" && item.value === "*") {
      names.push("*");
    } else if (
      item.kind === "identifier" &&
      item.value !== "as" &&
      previousTopLevel?.value !== "as"
    ) {
      names.push("default");
    }
    previousTopLevel = item;
  }
  return names;
}
