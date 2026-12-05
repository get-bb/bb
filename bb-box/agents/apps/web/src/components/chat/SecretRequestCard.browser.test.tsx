// agents: the card the agent's request for a secret is answered in. bb box has no computer that
// starts empty, the only kind a kept credential is given to, so the card offers no keeping and
// its answer keeps nothing.
import type { ThreadCommands } from "@bb-box/agents-client/page";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/page", () => ({
  thisPage: () => ({
    threadCommands: async () => undefined,
    signedIn: async () => undefined,
  }),
}));

import { act, render } from "../../../test/render";
import type { SecretRequestItem } from "~/model/secretRequest";
import { setThreadCommandsForTests } from "../../state/threadCommands";
import { SecretRequestCard } from "./SecretRequestCard";

const item = {
  id: "req_1",
  threadId: "thr_1",
  type: "secret_request",
  fields: [{ name: "API_KEY", description: "From the dashboard" }],
  purpose: "To call the API.",
  file: ".env",
  machine: "server",
  keep: true,
  secretStatus: "pending",
} as unknown as SecretRequestItem;

afterEach(() => setThreadCommandsForTests(undefined));

describe("SecretRequestCard", () => {
  it("offers no keeping, speaks of no sandbox, and keeps nothing it is given", async () => {
    const answered: unknown[] = [];
    setThreadCommandsForTests({
      answerSecret: async (input: unknown) => void answered.push(input),
    } as unknown as ThreadCommands);
    await using screen = await render(
      <SecretRequestCard item={item} visibility="local" />,
    );
    const text = screen.container.textContent ?? "";
    expect(text).toContain("The agent asks for a secret");
    expect(text).not.toMatch(/sandbox/i);
    expect(text).not.toContain("Keep in my credentials");
    expect(screen.container.querySelector("input[type='checkbox']")).toBeNull();

    const field = screen.container.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      set.call(field, "sk-123");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...screen.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Save securely",
    )!;
    await act(async () => save.click());
    await vi.waitFor(() => expect(answered).toHaveLength(1));
    expect(answered[0]).toEqual({
      threadId: "thr_1",
      turnItemId: "req_1",
      answer: { type: "save", values: { API_KEY: "sk-123" }, keep: false },
    });
  });
});
