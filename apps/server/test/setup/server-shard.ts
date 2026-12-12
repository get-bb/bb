import { basename } from "node:path";

function snakeShardIndex(position: number, count: number): number {
  const offset = position % count;
  const forward = Math.floor(position / count) % 2 === 0;
  return forward ? offset + 1 : count - offset;
}

export function serverTestShard<T extends { moduleId: string }>(
  files: readonly T[],
  { index, count }: { index: number; count: number },
): T[] {
  const harness: T[] = [];
  const regular: T[] = [];
  for (const file of files) {
    if (basename(file.moduleId).startsWith("bb-harness-")) {
      harness.push(file);
    } else {
      regular.push(file);
    }
  }

  return [harness, regular].flatMap((group) =>
    group
      .sort((a, b) =>
        a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0,
      )
      .filter((_, position) => snakeShardIndex(position, count) === index),
  );
}
