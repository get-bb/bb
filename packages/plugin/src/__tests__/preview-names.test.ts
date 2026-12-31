import {
  withPlainNames,
  withPreviewNames,
} from "@get-bb/plugin-sdk/internal/plain-names";
import { expect, it } from "vitest";

it("gives a plugin each preview field under both names", () => {
  expect(withPlainNames({ id: "a", experimental_icon: "Zap" })).toEqual({
    id: "a",
    experimental_icon: "Zap",
    icon: "Zap",
  });
});

it("gives bb only the listed fields under the names it reads", () => {
  expect(
    withPreviewNames({ id: "a", icon: "Zap", search: undefined }, [
      "icon",
      "search",
      "missing",
    ]),
  ).toEqual({
    id: "a",
    experimental_icon: "Zap",
    experimental_search: undefined,
  });
});
