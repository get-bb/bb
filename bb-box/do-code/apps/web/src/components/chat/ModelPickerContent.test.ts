import { describe, expect, it } from "vite-plus/test";

import { adjacentModelPickerView } from "./ModelPickerContent";

describe("adjacentModelPickerView", () => {
  it("moves between the starred models and all of them, wrapping round", () => {
    expect(
      adjacentModelPickerView({
        view: "favorites",
        hasModels: true,
        direction: 1,
      }),
    ).toBe("all");
    expect(
      adjacentModelPickerView({ view: "all", hasModels: true, direction: 1 }),
    ).toBe("favorites");
    expect(
      adjacentModelPickerView({
        view: "favorites",
        hasModels: true,
        direction: -1,
      }),
    ).toBe("all");
  });

  it("stays on the starred models while no models are offered", () => {
    expect(
      adjacentModelPickerView({
        view: "favorites",
        hasModels: false,
        direction: 1,
      }),
    ).toBe("favorites");
    expect(
      adjacentModelPickerView({ view: "all", hasModels: false, direction: 1 }),
    ).toBe("favorites");
    expect(
      adjacentModelPickerView({ view: "all", hasModels: false, direction: -1 }),
    ).toBe("favorites");
  });
});
