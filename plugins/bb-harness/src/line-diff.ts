const CONTEXT_LINES = 3;

function linesOf(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

export function lineDiff(path: string, before: string, after: string): string {
  const old = linesOf(before);
  const next = linesOf(after);
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) {
    head += 1;
  }
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < next.length - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail += 1;
  }
  if (head === old.length && head === next.length) {
    return "";
  }
  const from = Math.max(0, head - CONTEXT_LINES);
  const oldEnd = Math.min(old.length, old.length - tail + CONTEXT_LINES);
  const nextEnd = Math.min(next.length, next.length - tail + CONTEXT_LINES);
  const body = [
    ...old.slice(from, head).map((line) => ` ${line}`),
    ...old.slice(head, old.length - tail).map((line) => `-${line}`),
    ...next.slice(head, next.length - tail).map((line) => `+${line}`),
    ...old.slice(old.length - tail, oldEnd).map((line) => ` ${line}`),
  ];
  return [
    `--- ${before.length === 0 ? "/dev/null" : `a/${path}`}`,
    `+++ b/${path}`,
    `@@ -${oldEnd === from ? 0 : from + 1},${oldEnd - from} +${nextEnd === from ? 0 : from + 1},${nextEnd - from} @@`,
    ...body,
  ].join("\n");
}
