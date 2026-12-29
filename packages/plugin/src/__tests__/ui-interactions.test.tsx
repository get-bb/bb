// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { definePlugin } from "../app.js";
import { Interactions } from "../index.js";
import { loadPluginApp, renderSlot, rendererOf } from "../testing/app.js";

afterEach(cleanup);

const pick = {
  id: "pick",
  input: z.string().transform(async (value) => Number(value)),
  output: z
    .string()
    .min(1)
    .transform((value) => value.length),
};
const plain = { id: "plain", input: z.number(), output: z.string() };

async function setup() {
  let answer: ((value: string) => Promise<void>) | undefined;
  const app = await loadPluginApp(
    definePlugin({
      inject: [Interactions],
      apply({ interactions }) {
        interactions.render(pick, {
          component({ interaction, submit }) {
            answer = submit;
            return <p>{interaction.payload.toFixed(2)}</p>;
          },
        });
        interactions.render(plain, {
          component: ({ interaction }) => <p>{interaction.payload + 1}</p>,
          invalid: ({ cancel }) => (
            <button onClick={() => void cancel()}>Too old</button>
          ),
        });
      },
    }),
  );
  const submit = vi.fn(async () => {});
  const cancel = vi.fn(async () => {});
  const show = (interaction: typeof pick | typeof plain, payload: unknown) =>
    renderSlot(rendererOf(app, interaction as typeof plain), {
      interaction: {
        id: "i1",
        threadId: "t1",
        title: "Pick",
        createdAt: 0,
        expiresAt: null,
        payload: payload as number,
      },
      submit,
      cancel,
    });
  return { app, show, submit, cancel, answer: () => answer! };
}

it("shows the parsed question, and sends the answer as it was written", async () => {
  const { show, submit, answer } = await setup();
  show(pick, "4");
  await screen.findByText("4.00");
  await expect(answer()("")).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  await answer()("abc");
  expect(submit).toHaveBeenCalledExactlyOnceWith("abc");
});

it("refuses an answer once the question is gone", async () => {
  const { show, submit, answer } = await setup();
  show(pick, "4");
  await screen.findByText("4.00");
  const late = answer();
  cleanup();
  await expect(late("abc")).rejects.toThrow("Interaction closed");
  expect(submit).not.toHaveBeenCalled();
});

it("can still be cancelled when the question does not fit the contract", async () => {
  const { show, cancel } = await setup();
  show(pick, false);
  fireEvent.click(await screen.findByText("Cancel"));
  expect(cancel).toHaveBeenCalledOnce();
  show(plain, "old");
  fireEvent.click(screen.getByText("Too old"));
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));
  show(plain, 1);
  screen.getByText("2");
});
