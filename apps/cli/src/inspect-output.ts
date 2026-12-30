export function printRow(
  ...cells: (string | number | null | undefined)[]
): void {
  const line = cells.filter((cell) => cell != null && cell !== "").join("  ");
  console.log(
    line.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (char) => {
      if (char === "\n") return "\\n";
      if (char === "\r") return "\\r";
      if (char === "\t") return "\\t";
      return "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0");
    }),
  );
}

export function timestamp(ms: number | null): string {
  if (ms === null) return "never";
  return new Date(ms).toJSON() ?? "unknown";
}
