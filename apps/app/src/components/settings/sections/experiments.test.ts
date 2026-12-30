import { defaultExperiments, earlyAdopterExperiments } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { visibleExperimentKeys } from "./experiments";

describe("visibleExperimentKeys", () => {
  it("requires an explicit opt-in for Connect WebSockets", () => {
    expect(visibleExperimentKeys(false)).toContain("connectWebSockets");
    expect(defaultExperiments.connectWebSockets).toBe(false);
    expect(earlyAdopterExperiments.connectWebSockets).toBe(false);
  });
  it("hides performance diagnostics when startup permission is absent", () => {
    expect(visibleExperimentKeys(false)).not.toContain(
      "performanceDiagnostics",
    );
    expect(visibleExperimentKeys(false)).toEqual(
      expect.arrayContaining(["serverMove", "pluginUpdates"]),
    );
  });
});
