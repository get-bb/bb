// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import * as v from "valibot";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { defineComponent } from "../../next.js";
import {
  defineInteraction,
  type InteractionProps,
} from "../../slot-contracts.js";
import { loadPluginApp, renderSlot } from "../app.js";
afterEach(cleanup);
it("pairs a validated card with the original wire submission and rejects stale calls", async () => {
  const contract = defineInteraction({
    id: "pick",
    input: v.pipeAsync(
      v.string(),
      v.transformAsync(async (value) => Number(value)),
    ),
    output: v.pipe(
      v.string(),
      v.minLength(1),
      v.transform((value) => value.length),
    ),
  });
  let answer: InteractionProps<typeof contract>["submit"] | undefined;
  const entry = defineComponent({
    runtime: "app",
    inject: ["slots"],
    apply(ctx) {
      ctx.slots.register(contract, {
        component({ interaction, submit }) {
          answer = submit;
          return <span>{interaction.payload.toFixed(2)}</span>;
        },
      });
    },
  });
  const app = await loadPluginApp(entry);
  const submit = vi.fn(async () => {}),
    cancel = vi.fn(async () => {});
  const props = {
    interaction: {
      id: "abc",
      threadId: "t",
      title: "Pick",
      createdAt: 0,
      expiresAt: null,
      payload: "4",
    },
    submit,
    cancel,
  };
  const slot = renderSlot(app.pendingInteractions[0]!, props);
  await waitFor(() => expect(slot.getByText("4.00")).toBeTruthy());
  if (!answer) throw new Error("Missing renderer");
  await expect(answer("")).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  await answer("abc");
  expect(submit).toHaveBeenCalledWith("abc");
  cleanup();
  await expect(answer("abc")).rejects.toThrow(/closed/);
  const bad = renderSlot(app.pendingInteractions[0]!, {
    ...props,
    interaction: { ...props.interaction, payload: false },
  });
  fireEvent.click(bad.getByText("Cancel"));
  expect(cancel).toHaveBeenCalledOnce();
});
