import { describe, expect, it } from "vitest";
import type { ReasoningLevel } from "@bb/domain";
import { cycleReasoningValue } from "./modelPickerCycle";

describe("cycleReasoningValue", () => {
  const unorderedOptions = [
    { value: "max", label: "Max" },
    { value: "low", label: "Low" },
    { value: "high", label: "High" },
  ] satisfies readonly { value: ReasoningLevel; label: string }[];

  it("cycles in the provider's own order once any level is provider-specific", () => {
    const providerSpecific = [
      { value: "off", label: "Off" },
      { value: "minimal", label: "Minimal" },
      { value: "high", label: "High" },
    ];
    expect(cycleReasoningValue(providerSpecific, "off", "forward")).toBe(
      "minimal",
    );
    expect(cycleReasoningValue(providerSpecific, "minimal", "forward")).toBe(
      "high",
    );
    expect(cycleReasoningValue(providerSpecific, "high", "forward")).toBe(
      "off",
    );
    expect(cycleReasoningValue(providerSpecific, "minimal", "backward")).toBe(
      "off",
    );
  });

  it("cycles in canonical rank rather than provider response order", () => {
    expect(cycleReasoningValue(unorderedOptions, "low", "forward")).toBe(
      "high",
    );
    expect(cycleReasoningValue(unorderedOptions, "high", "forward")).toBe(
      "max",
    );
    expect(cycleReasoningValue(unorderedOptions, "high", "backward")).toBe(
      "low",
    );
  });

  it("wraps at both canonical edges", () => {
    expect(cycleReasoningValue(unorderedOptions, "max", "forward")).toBe("low");
    expect(cycleReasoningValue(unorderedOptions, "low", "backward")).toBe(
      "max",
    );
  });

  it("keeps canonical direction when the current effort is unsupported", () => {
    expect(cycleReasoningValue(unorderedOptions, "medium", "forward")).toBe(
      "high",
    );
    expect(cycleReasoningValue(unorderedOptions, "medium", "backward")).toBe(
      "low",
    );
  });
});
