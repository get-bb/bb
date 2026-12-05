import { ThreadId } from "@bb-box/agents-shared/types";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

// The child thread's shell, which carries the model Agents' subagent entities lack.
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useThreadShell: (ref: { threadId: string } | null) =>
    ref?.threadId === "child"
      ? { model: { model: "anthropic/claude-opus-4-7" } }
      : null,
}));

import { SubagentAvatar } from "./V2LifecycleRow";
import { subagentModelLabel } from "./SubagentTooltipContent";

describe("SubagentAvatar", () => {
  it("draws the maker's glyph for an Agents subagent, not the provider's initials", () => {
    const html = renderToStaticMarkup(
      <SubagentAvatar modelSlug="anthropic/claude-opus-4-7" status="running" />,
    );
    expect(html).toContain("<svg");
    expect(html).not.toContain(">AG<");
  });

  it("falls back to the provider's initials without a model", () => {
    const html = renderToStaticMarkup(<SubagentAvatar status="running" />);
    expect(html).toContain(">AG<");
  });

  it("reads the model from the child thread when the subagent carries none", () => {
    const html = renderToStaticMarkup(
      <SubagentAvatar
        childThreadRef={{
          threadId: ThreadId.make("child"),
        }}
        status="running"
      />,
    );
    expect(html).toContain("<svg");
    expect(html).not.toContain(">AG<");
  });

  it("gives a gateway model without a glyph its maker's initials", () => {
    const html = renderToStaticMarkup(
      <SubagentAvatar modelSlug="openrouter/x-ai/grok-5" status="running" />,
    );
    expect(html).toContain(">XA<");
  });
});

describe("subagentModelLabel", () => {
  const catalog = {
    models: [
      {
        id: "acme/x",
        name: "X Model",
        reasoning: false,
        inputCost: 0,
        outputCost: 0,
      },
    ],
    defaultModel: "acme/x",
  };

  it("names a sub-agent's model as the catalog does, else by its id", () => {
    expect(subagentModelLabel(catalog, " acme/x ")).toBe("X Model");
    expect(subagentModelLabel(catalog, "x model")).toBe("X Model");
    expect(subagentModelLabel(catalog, "custom/model")).toBe("custom/model");
    expect(subagentModelLabel(null, "acme/x")).toBe("acme/x");
    expect(subagentModelLabel(catalog, " ")).toBe("Not reported");
    expect(subagentModelLabel(catalog, null)).toBe("Not reported");
  });
});
