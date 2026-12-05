import type { ModelCatalog } from "@bb-box/agents-client/appSettings";
import type { ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render as renderUi } from "../../../test/render";
import { ProviderModelPicker } from "./ProviderModelPicker";

// Returns the trigger's visible text, which is what the user reads before opening the picker.
async function triggerText(node: ReactNode) {
  await using screen = await renderUi(node);
  return screen.container.querySelector("button")?.textContent ?? "";
}

const model = (id: string, name: string) => ({
  id,
  name,
  reasoning: false,
  inputCost: 0,
  outputCost: 0,
});

function renderPicker(input: { catalog: ModelCatalog | null; model: string }) {
  return triggerText(
    <ProviderModelPicker
      catalog={input.catalog}
      model={input.model}
      onModelChange={() => {}}
    />,
  );
}

describe("ProviderModelPicker", () => {
  it("shows a model the list does not offer by its id: it is what a message goes to", async () => {
    const label = await renderPicker({
      catalog: {
        models: [model("acme/fallback", "Fallback model")],
        defaultModel: "acme/fallback",
      },
      model: "acme/missing",
    });

    expect(label).toContain("acme/missing");
    expect(label).not.toContain("Fallback model");
  });

  it("prefers the matching model", async () => {
    const label = await renderPicker({
      catalog: {
        models: [
          model("acme/fallback", "Fallback model"),
          model("acme/selected", "Selected model"),
        ],
        defaultModel: "acme/fallback",
      },
      model: "acme/selected",
    });

    expect(label).toContain("Selected model");
    expect(label).not.toContain("Fallback model");
  });

  it("shows the model's id while the models are not known", async () => {
    expect(
      await renderPicker({ catalog: null, model: "acme/pending" }),
    ).toContain("acme/pending");
    expect(await renderPicker({ catalog: null, model: "" })).toContain(
      "Choose model",
    );
  });

  it("draws the initials of a model of no known maker in the resting trigger", async () => {
    const label = await triggerText(
      <ProviderModelPicker
        catalog={{ models: [model("acme/x", "X")], defaultModel: "acme/x" }}
        model="acme/x"
        size="xs"
        onModelChange={() => {}}
      />,
    );

    expect(label).toContain("AC");
  });
});
