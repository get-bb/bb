import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { resolveTerminalHost } from "./TerminalHostSelector";

const studio = makeHost({
  id: "host-studio",
  name: "Studio",
});
const laptop = makeHost({
  ...studio,
  id: "host-laptop",
  name: "Laptop",
});

describe("resolveTerminalHost", () => {
  it("falls back from an unavailable preference to a connected machine", () => {
    const offlineLaptop = { ...laptop, status: "disconnected" as const };

    expect(
      resolveTerminalHost({
        hosts: [offlineLaptop, studio],
        preferredHostId: offlineLaptop.id,
        primaryHostId: offlineLaptop.id,
      }),
    ).toBe(studio);
  });
});
