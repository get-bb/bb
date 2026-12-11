export type DiffLine = {
  kind: "same" | "added" | "removed";
  text: string;
};
export type DiffPart = DiffLine | { kind: "skipped"; count: number };

const MAX_CELLS = 4_000_000;

function linesOf(text: string): string[] {
  return text === "" ? [] : text.split(/\r?\n/u);
}

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const removed = (text: string): DiffLine => ({ kind: "removed", text });
  const added = (text: string): DiffLine => ({ kind: "added", text });
  if ((a.length + 1) * (b.length + 1) > MAX_CELLS) {
    return [...a.map(removed), ...b.map(added)];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(
              table[(i + 1) * width + j] ?? 0,
              table[i * width + j + 1] ?? 0,
            );
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] ?? "";
    const right = b[j] ?? "";
    if (left === right) {
      out.push({ kind: "same", text: left });
      i += 1;
      j += 1;
    } else if (
      (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)
    ) {
      out.push(removed(left));
      i += 1;
    } else {
      out.push(added(right));
      j += 1;
    }
  }
  for (; i < a.length; i += 1) out.push(removed(a[i] ?? ""));
  for (; j < b.length; j += 1) out.push(added(b[j] ?? ""));
  return out;
}

export function withContext(
  lines: readonly DiffLine[],
  context = 3,
): DiffPart[] {
  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let k = index - context; k <= index + context; k += 1) near.add(k);
  });
  const parts: DiffPart[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (line.kind !== "same" || near.has(index)) {
      if (skipped > 0) parts.push({ kind: "skipped", count: skipped });
      skipped = 0;
      parts.push(line);
    } else skipped += 1;
  });
  if (skipped > 0) parts.push({ kind: "skipped", count: skipped });
  return parts;
}

export function definitionParts(definition: Record<string, unknown> | null): {
  description: string;
  details: string;
} {
  if (definition === null) return { description: "", details: "" };
  const { description, ...rest } = definition;
  return {
    description: typeof description === "string" ? description : "",
    details:
      Object.keys(rest).length === 0 ? "" : JSON.stringify(rest, null, 2),
  };
}

export function changeDiff(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): { description: DiffPart[]; details: DiffPart[] } {
  const old = definitionParts(before);
  const now = definitionParts(after);
  return {
    description: withContext(lineDiff(old.description, now.description)),
    details: withContext(lineDiff(old.details, now.details)),
  };
}

export function diffText(parts: readonly DiffPart[], indent = ""): string[] {
  return parts.map((part) =>
    part.kind === "skipped"
      ? `${indent}  … ${part.count} unchanged ${part.count === 1 ? "line" : "lines"}`
      : `${indent}${part.kind === "added" ? "+ " : part.kind === "removed" ? "- " : "  "}${part.text}`,
  );
}

export function hasChanges(parts: readonly DiffPart[]): boolean {
  return parts.some((part) => part.kind === "added" || part.kind === "removed");
}
