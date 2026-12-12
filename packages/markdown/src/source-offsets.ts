export interface TextEdit {
  end: number;
  replacement: string;
  start: number;
}

export interface EditedText {
  edits: readonly TextEdit[];
  text: string;
}

export type OffsetBias = "end" | "start";

export function mapOffsetThroughEdits(
  edits: readonly TextEdit[],
  offset: number,
  bias: OffsetBias,
): number {
  let delta = 0;
  for (const edit of edits) {
    const outputStart = edit.start + delta;
    const outputEnd = outputStart + edit.replacement.length;
    if (offset < outputStart || (offset === outputStart && bias === "start")) {
      return offset - delta;
    }
    if (offset < outputEnd || (offset === outputEnd && bias === "end")) {
      return bias === "start" ? edit.start : edit.end;
    }
    delta += edit.replacement.length - (edit.end - edit.start);
  }
  return offset - delta;
}

export type SourceOffsetMap = (offset: number, bias: OffsetBias) => number;

export function composeSourceOffsetMaps(
  steps: ReadonlyArray<readonly TextEdit[]>,
): SourceOffsetMap {
  const changedSteps = steps.filter((edits) => edits.length > 0).reverse();
  return (offset, bias) =>
    changedSteps.reduce(
      (current, edits) => mapOffsetThroughEdits(edits, current, bias),
      offset,
    );
}
