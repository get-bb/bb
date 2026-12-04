import { describe, expect, it } from "vitest";
import { catalogOperationName } from "../src/operations.ts";

describe("an operation's name in the catalog", () => {
  it("is Do Code's, with a part that has a dash in it in camel case", () => {
    expect(catalogOperationName("model-access.startSignIn")).toBe(
      "modelAccess.startSignIn",
    );
    expect(catalogOperationName("threads.send")).toBe("threads.send");
    expect(catalogOperationName("web-search.run-it")).toBe("webSearch.runIt");
  });
});
