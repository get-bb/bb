import type { Text } from "mdast";

type Position = NonNullable<Text["position"]>;
type Point = Position["start"];

const CHARACTER_REFERENCE_PREFIX_PATTERN =
  /^&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iu;

export type ValueOffsetResolver = (valueIndex: number) => number;

function alignValueToSource(source: string, value: string): number[] {
  const offsets = new Array<number>(value.length);
  let sourceIndex = 0;
  let valueIndex = 0;
  while (valueIndex < value.length && sourceIndex < source.length) {
    const sourceCharacter = source[sourceIndex];
    if (sourceCharacter === value[valueIndex]) {
      offsets[valueIndex] = sourceIndex;
      sourceIndex += 1;
      valueIndex += 1;
      continue;
    }
    if (
      sourceCharacter === "\\" &&
      source[sourceIndex + 1] === value[valueIndex]
    ) {
      offsets[valueIndex] = sourceIndex;
      sourceIndex += 2;
      valueIndex += 1;
      continue;
    }
    const reference =
      sourceCharacter === "&"
        ? CHARACTER_REFERENCE_PREFIX_PATTERN.exec(source.slice(sourceIndex))
        : null;
    if (reference !== null) {
      offsets[valueIndex] = sourceIndex;
      sourceIndex += reference[0].length;
      valueIndex += 1;
      continue;
    }
    sourceIndex += 1;
  }
  for (; valueIndex < value.length; valueIndex += 1) {
    offsets[valueIndex] = source.length;
  }
  return offsets;
}

export function valueOffsetResolver(
  node: { position?: Position | undefined; value: string },
  source: string,
): ValueOffsetResolver | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return null;
  }
  const sourceSlice = source.slice(start, end);
  if (sourceSlice === node.value) {
    return (valueIndex) => start + valueIndex;
  }
  let offsets: number[] | null = null;
  return (valueIndex) => {
    offsets ??= alignValueToSource(sourceSlice, node.value);
    return (
      start +
      (valueIndex >= node.value.length
        ? sourceSlice.length
        : (offsets[valueIndex] ?? sourceSlice.length))
    );
  };
}

function pointAt(source: string, from: Point, offset: number): Point {
  let line = from.line;
  let column = from.column;
  for (let index = from.offset ?? 0; index < offset; index += 1) {
    if (source[index] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column, offset };
}

export function positionBetween(
  source: string,
  anchor: Position,
  start: number,
  end: number,
): Position {
  const startPoint = pointAt(source, anchor.start, start);
  return { start: startPoint, end: pointAt(source, startPoint, end) };
}
