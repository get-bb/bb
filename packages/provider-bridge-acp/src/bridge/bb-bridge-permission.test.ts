import { describe, expect, it } from "vitest";
import { isBbBridgeToolPermission } from "./bb-bridge-permission.js";

const toolNames = ["check_ui", "ui_examples"];

describe("isBbBridgeToolPermission", () => {
  it.each([
    [{ name: "mcp_bb-bridge_check_ui", kind: "other" }, true],
    [{ name: "mcp__bb-bridge__ui_examples" }, true],
    [{ title: "Run mcp_bb-bridge_check_ui", kind: "other" }, true],
    [{ title: "mcp__bb-bridge__check_ui" }, true],
    [{ name: "mcp_bb-bridge_other_tool" }, false],
    [{ name: "mcp_github_check_ui" }, false],
    [{ name: "check_ui" }, false],
    [{ name: "run_command", title: "Run mcp_bb-bridge_check_ui" }, false],
    [{ name: "mcp_bb-bridge_check_ui", kind: "execute" }, false],
    [{ title: "Run echo mcp_bb-bridge_check_ui", kind: "other" }, false],
    [{ title: "Run grep mcp_bb-bridge_check_ui" }, false],
  ])("%j -> %s", (toolCall, expected) => {
    expect(isBbBridgeToolPermission({ toolCall, toolNames })).toBe(expected);
  });

  it("allows nothing when the session has no bb-bridge tools", () => {
    expect(
      isBbBridgeToolPermission({
        toolCall: { name: "mcp_bb-bridge_check_ui" },
        toolNames: [],
      }),
    ).toBe(false);
    expect(isBbBridgeToolPermission({ toolCall: undefined, toolNames })).toBe(
      false,
    );
  });
});
