// What a tool call is called in the work log (`toolTitle`): a built-in tool's own title, a
// connector's tool as "Connector: Tool", and a bb box's own tools by the app and operation they
// reach, not by `box_call_operation`.
import { describe, expect, it } from "vitest";
import { toolTitle } from "../src/toolTitles.ts";

describe("toolTitle", () => {
  it("names built-in tools and connectors' tools as before", () => {
    expect(toolTitle("bash")).toBe("Command");
    expect(toolTitle("docs__add_note")).toBe("Docs: Add note");
    expect(toolTitle("some_tool")).toBe("Some tool");
    expect(toolTitle("  ")).toBeNull();
  });

  it("names a call of the box's tools by its app and operation", () => {
    expect(toolTitle("box_list_apis", {})).toBe("List the box's APIs");
    expect(
      toolTitle(
        "box_call_operation",
        { api: "app.local.jot", operation: "add", input: { text: "Hi" } },
        { app: "Jot" },
      ),
    ).toBe("Call Jot: add");
    // Before its app's name is known, its API's.
    expect(
      toolTitle("box_call_operation", {
        api: "app.local.jot",
        operation: "list",
      }),
    ).toBe("Call app.local.jot: list");
    expect(
      toolTitle(
        "box_describe_api",
        { api: "app.bb.box", operation: "apps.list" },
        { app: "bb box" },
      ),
    ).toBe("Describe bb box: apps.list");
    expect(
      toolTitle("box_describe_api", { api: "app.local.jot" }, { app: "Jot" }),
    ).toBe("Describe Jot");
    // While the model is still writing the arguments.
    expect(toolTitle("box_call_operation", {})).toBe("Call an app");
    expect(toolTitle("box_describe_api", null)).toBe("Describe an API");
  });
});
