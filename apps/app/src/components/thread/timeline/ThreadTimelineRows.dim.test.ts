import type { ThreadTimelineViewRow } from "@bb/thread-view";
import { buildTimelineViewRows } from "@bb/thread-view";
import { describe, expect, it } from "vitest";
import { commandRow } from "@/test/fixtures/thread-timeline-rows";
import {
  PAST_ROW_DIM_CLASS_NAME,
  pastRowDimClassName,
} from "./ThreadTimelineRows";

function viewRow(
  rows: Parameters<typeof buildTimelineViewRows>[0],
): ThreadTimelineViewRow {
  const built = buildTimelineViewRows(rows);
  const first = built[0];
  if (!first) {
    throw new Error("expected at least one view row");
  }
  return first;
}

describe("pastRowDimClassName", () => {
  it("keeps the active-latest bundle prominent but recedes it once scope is idle", () => {
    const bundle = viewRow([
      commandRow({ id: "cmd-1", command: "pnpm build", sourceSeqStart: 1 }),
      commandRow({ id: "cmd-2", command: "pnpm test", sourceSeqStart: 2 }),
    ]);
    expect(bundle.kind).toBe("bundle-summary");

    expect(
      pastRowDimClassName({
        activeLatestBundleId: bundle.id,
        scopeActive: true,
        row: bundle,
      }),
    ).toBeUndefined();

    expect(
      pastRowDimClassName({
        activeLatestBundleId: bundle.id,
        scopeActive: false,
        row: bundle,
      }),
    ).toBe(PAST_ROW_DIM_CLASS_NAME);
  });
});
