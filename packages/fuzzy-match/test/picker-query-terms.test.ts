import { describe, expect, it } from "vitest";
import { searchPickerOptions } from "../src/index.js";

const routedModel = {
  label: "Atlas V4 Pro",
  routeProviderId: "cloudroute-go",
  value: "cloudroute-go/atlas-v4-pro",
};
const otherRoute = {
  ...routedModel,
  routeProviderId: "local",
  value: "local/atlas-v4-pro",
};
const otherModel = {
  ...routedModel,
  label: "Orion V4 Flash",
  value: "cloudroute-go/orion-v4-flash",
};
const options = [otherRoute, routedModel, otherModel];

function search(query: string) {
  return searchPickerOptions({
    options,
    query,
    getLabel: (option) => option.label,
    getAliases: (option) => [option.routeProviderId, option.value],
  });
}

describe("picker search across labels and route aliases", () => {
  it.each(["Atlas", "cloudroute", "Atlas V4"])(
    "finds the routed model with the control query %j",
    (query) => {
      expect(search(query)).toContain(routedModel);
    },
  );

  it.each(["Atlas cloudroute", "cloudroute Atlas", "CLOUDROUTE\t  Atlas"])(
    "requires every term in %j without requiring the same field or order",
    (query) => {
      expect(search(query)).toEqual([routedModel]);
    },
  );

  it("allows a small typo in a long term across separate fields", () => {
    expect(search("Atlus cloxdroute")).toEqual([routedModel]);
  });

  it("matches terms in reverse order within one label", () => {
    expect(search("V4 Atlas")).toEqual([otherRoute, routedModel]);
  });

  it("ranks regular matches ahead of typo fallbacks", () => {
    const exact = { ...routedModel, label: "Atlus V4 Pro" };
    expect(
      searchPickerOptions({
        options: [routedModel, exact],
        query: "Atlus cloudroute",
        getLabel: (option) => option.label,
        getAliases: (option) => [option.routeProviderId, option.value],
      }),
    ).toEqual([exact, routedModel]);
  });

  it("tolerates a transposed pair in a long term but does not correct short terms", () => {
    expect(search("Atals cloudroute")).toEqual([routedModel]);
    expect(search("Atxa cloudroute")).toEqual([]);
  });

  it("rejects a row when one term is unrelated", () => {
    expect(search("Atlas cloudroute zzzzzzzz")).toEqual([]);
  });
});
