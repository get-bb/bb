import { describe, expect, it } from "vitest";
import {
  pluginCategoryFilterOptions,
  readPluginBrowseParams,
  sortPluginEntries,
} from "./plugin-browse";

describe("plugin category filters", () => {
  it("omits missing categories even when previously selected, preserving Local and custom categories", () => {
    expect(
      pluginCategoryFilterOptions(
        [
          { categoryId: "thread-content", category: "Thread Content" },
          {},
          { category: "Thread Content" },
          { categoryId: "thread-content" },
          { categoryId: "local", category: "Local" },
          { categoryId: "observability", category: "Observability" },
        ],
        ["uncategorized"],
      ),
    ).toEqual([
      { id: "thread-content", label: "Thread Content", count: 1 },
      { id: "local", label: "Local", count: 1 },
      { id: "observability", label: "Observability", count: 1 },
    ]);
  });
});

describe("plugin sort order", () => {
  it("keeps unknown counts last in either direction and breaks ties by name then entry id", () => {
    const entries = [
      { entryId: "c", displayName: "Same", installs: 12 },
      { entryId: "a", displayName: "A", installs: 12 },
      { entryId: "b", displayName: "Same", installs: 12 },
      { entryId: "other", displayName: "Other", installs: 4 },
      { entryId: "unknown", displayName: "Unknown", installs: null },
    ];
    const ids = (direction: "asc" | "desc") =>
      sortPluginEntries(entries, "most-installed", direction).map(
        (entry) => entry.entryId,
      );
    expect(ids("asc")).toEqual(["other", "a", "b", "c", "unknown"]);
    expect(ids("desc")).toEqual(["a", "b", "c", "other", "unknown"]);
  });
});

describe("plugin browse parameters", () => {
  it("reads repeated categories but ignores them on a category shelf", () => {
    const params = new URLSearchParams(
      "category=local&category=custom&sort=name",
    );
    expect(readPluginBrowseParams(params)).toEqual({
      query: "",
      selectedCategories: ["local", "custom"],
      requestedSort: "name",
      sortDirection: "asc",
    });
    params.set("shelf", "category:security");
    params.set("sort", "unknown");
    params.set("direction", "unknown");
    expect(readPluginBrowseParams(params)).toEqual({
      query: "",
      selectedCategories: [],
      requestedSort: null,
      sortDirection: "desc",
    });
  });
});
