// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parts } from "./src/parts";

const { Files, Message, Options, Reactions, Working } = parts;
afterEach(cleanup);

const start = new Date(2026, 6, 1, 18, 0).getTime();
const from = (createdAt: number, role: "assistant" | "user" = "assistant") => ({
  id: String(createdAt),
  role,
  createdAt,
});
const menu = <button>Menu</button>;

it("joins replies sent close together and keeps their actions beside them", () => {
  const reply = (createdAt: number, next: ReturnType<typeof from> | null) => (
    <Message
      message={from(createdAt)}
      previousMessage={null}
      nextMessage={next}
      actions={menu}
    >
      Body
    </Message>
  );
  const { container, rerender } = render(reply(start, from(start + 1000)));
  const row = container.firstElementChild!;
  expect(row.hasAttribute("data-continues")).toBe(true);
  expect(row.hasAttribute("data-follows")).toBe(false);
  expect(row.lastElementChild?.textContent).toBe("Menu");
  const midnight = new Date(2026, 6, 2, 0, 0).getTime();
  for (const [at, next] of [
    [start, from(start + 1000, "user")],
    [start, from(start + 1800000)],
    [midnight - 500, from(midnight)],
    [start, null],
  ] as const) {
    rerender(reply(at, next));
    expect(row.hasAttribute("data-continues")).toBe(false);
  }
});

it("tints people's messages and animates only new ones", () => {
  const message = (createdAt: number) => (
    <Message
      message={from(createdAt, "user")}
      previousMessage={null}
      nextMessage={null}
      actions={menu}
    >
      Mine
    </Message>
  );
  render(message(start));
  const old = screen.getByText("Mine");
  expect(old.hasAttribute("data-mine")).toBe(true);
  expect(old.hasAttribute("data-arriving")).toBe(false);
  expect(screen.getByRole("button", { name: "Menu" })).toBeTruthy();
  cleanup();
  render(message(Date.now()));
  expect(screen.getByText("Mine").hasAttribute("data-arriving")).toBe(true);
});

it("shows cards below the bubble, and no empty bubble without text", () => {
  const { container } = render(
    <Message
      message={from(start)}
      previousMessage={null}
      nextMessage={null}
      actions={menu}
      below={<p>Card</p>}
    />,
  );
  expect(screen.getByText("Card")).toBeTruthy();
  expect(container.querySelector(".agent-chat-bubble")).toBeNull();
});

it("says what the agent is doing, and names reactions for screen readers", () => {
  const view = render(<Working portrait="🙂" />);
  expect(screen.getByRole("status").textContent).toBe("🙂Thinking");
  view.rerender(<Working portrait="🙂" label="Reading the docs" />);
  expect(screen.getByRole("status").textContent).toBe("🙂Reading the docs");
  view.rerender(<Reactions values={["😎"]} />);
  expect(screen.getByRole("img", { name: "Reactions: 😎" })).toBeTruthy();
});

it("falls back to a download, or to a note when the file is elsewhere", () => {
  const files = [
    { id: "a", name: "photo.png", preview: true, src: "/photo" },
    { id: "b", name: "recipe.pdf", preview: false, src: "/recipe" },
  ];
  const { rerender } = render(<Files files={files} />);
  expect(
    screen.getByRole("link", { name: "Download recipe.pdf" }),
  ).toBeTruthy();
  fireEvent.error(screen.getByRole("img", { name: "photo.png" }));
  expect(screen.getByRole("link", { name: "Download photo.png" })).toBeTruthy();
  rerender(<Files files={files} unavailable="Open it in Grok Bot." />);
  expect(
    screen.getByText("Couldn’t load photo.png. Open it in Grok Bot."),
  ).toBeTruthy();
});

it("sends one choice, lets a failed one be retried, and locks once answered", async () => {
  const options = [{ label: "Tea", detail: "Hot" }, { label: "Coffee" }];
  const onPick = vi
    .fn()
    .mockRejectedValueOnce(new Error("No longer available"))
    .mockResolvedValue(true);
  const { rerender } = render(
    <Options options={options} selected={null} onPick={onPick} />,
  );
  const coffee = screen.getByRole("button", { name: "Coffee" });
  fireEvent.click(coffee);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "No longer available",
  );
  fireEvent.click(coffee);
  await waitFor(() => expect(coffee.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(screen.getByRole("button", { name: /Tea/ }));
  expect(onPick).toHaveBeenCalledTimes(2);
  expect(onPick).toHaveBeenLastCalledWith(1);
  rerender(<Options options={options} selected={0} onPick={onPick} />);
  expect(
    screen.getByRole("button", { name: /Tea/, pressed: true }),
  ).toBeTruthy();
  cleanup();
  render(<Options options={options} selected={null} answer="Water" />);
  expect(screen.getByText("Answered: Water")).toBeTruthy();
  for (const button of screen.getAllByRole("button"))
    expect(button.hasAttribute("disabled")).toBe(true);
});
