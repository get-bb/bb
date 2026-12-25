// @vitest-environment jsdom
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CommentComposer } from "./task-activity.js";

afterEach(cleanup);

it.each(["paste", "picker"])("stages a comment image via %s", (source) => {
  const slot = renderSlot(
    {
      component: () => (
        <CommentComposer
          taskId="task-1"
          notificationTarget={{ kind: "none" }}
        />
      ),
    },
    {},
  );
  const submit = slot.getByRole("button", { name: "Comment" });
  expect(submit.hasAttribute("disabled")).toBe(true);

  const files = [new File(["png"], "capture.png", { type: "image/png" })];
  if (source === "paste") {
    fireEvent.paste(slot.container.querySelector(".tiptap")!, {
      clipboardData: { files, getData: () => "" },
    });
  } else {
    fireEvent.change(slot.container.querySelector('input[type="file"]')!, {
      target: { files },
    });
  }

  expect(submit.hasAttribute("disabled")).toBe(false);
  fireEvent.click(slot.getByRole("button", { name: "Remove capture.png" }));
  expect(submit.hasAttribute("disabled")).toBe(true);
});
