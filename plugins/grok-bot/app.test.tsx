// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Shell, ThreadsView } from "@get-bb/plugin";
import { fakeService } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { Account, Activity } from "./app";
import { GrokBot, type Link } from "./contract";
import { ChatMessage, Options } from "./src/chat";

afterEach(cleanup);
const load = () =>
  loadPluginApp(() => import("./app"), { pluginId: "bb--grok-bot" });
async function mount(
  component: React.ComponentType,
  services: NonNullable<Parameters<typeof renderSlot>[2]>["services"],
) {
  const options = { appContext: await load(), services };
  return renderSlot({ component }, {}, options);
}
const bot = { id: "leaf", name: "Leaf", detail: "Helper", color: null };

it("registers its presentation, settings and info section", async () => {
  const app = await load();
  expect(addedTo(app, Shell, "agentPresentation")).toMatchObject([
    { providerId: "bb--grok-bot", activity: "hidden", message: ChatMessage },
  ]);
  expect(addedTo(app, Shell, "settingsSection")).toMatchObject([
    { id: "account" },
  ]);
  expect(addedTo(app, ThreadsView, "infoSection")).toMatchObject([
    { id: "recent" },
  ]);
});

it("shows the sign-in link and the code to compare", async () => {
  let waiting = false;
  const services = [
    fakeService(GrokBot, {
      status: () => ({ connected: false, waiting, error: null }),
      links: () => ({}),
      list: () => [],
      connect: async () => {
        waiting = true;
        return { code: "123456", url: "https://cursor.com/loginDeepControl" };
      },
    }),
  ];
  const first = await mount(Account, services);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(waiting).toBe(true));
  first.unmount();
  await mount(Account, services);
  expect(
    await screen.findByRole("button", { name: "Cancel sign-in" }),
  ).toBeTruthy();
});

it("offers the action that fits each bot's sync state", async () => {
  const add = vi.fn(async () => ({ threadId: "t" }));
  const opened: object[] = [];
  const base = { threadId: "t", archived: false, syncing: false, error: null };
  const cases: [Link | undefined, string][] = [
    [undefined, "Add to threads"],
    [base, "Open"],
    [{ ...base, archived: true }, "Restore"],
    [{ ...base, error: "Limit reached" }, "Retry sync"],
  ];
  for (const [link, label] of cases) {
    const services = [
      fakeService(GrokBot, {
        status: () => ({ connected: true, waiting: false, error: null }),
        links: (): Record<string, Link> => (link ? { leaf: link } : {}),
        list: () => [bot],
        add,
      }),
    ];
    const slot = await mount(Account, services);
    const button = await screen.findByRole("button", { name: label });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    opened.push(...slot.inspection.navigateCalls);
    if (link?.error) expect(screen.getByRole("alert")).toBeTruthy();
    cleanup();
  }
  expect(opened).toMatchObject([{ method: "toThread", threadId: "t" }]);
  await waitFor(() => expect(add).toHaveBeenCalledTimes(3));
});

it("shows a reply that failed, and dots while the bot works", async () => {
  const show = (activity: object | null) =>
    mount(
      () => <Activity threadId="t" working={false} />,
      [fakeService(GrokBot, { activity: () => activity as null })],
    );
  await show({ kind: "failed", message: "Usage limit reached" });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Usage limit reached",
  );
  cleanup();
  await show({ kind: "working", until: Date.now() + 1000 });
  expect(await screen.findByRole("status")).toBeTruthy();
});

it("sends one choice and explains a refusal", async () => {
  const picker = {
    options: [
      { label: "Tea", detail: "Hot" },
      { label: "Coffee", detail: null },
    ],
    answer: null,
    open: true,
  };
  const onPick = vi
    .fn()
    .mockRejectedValueOnce(new Error("No longer available"))
    .mockResolvedValue(true);
  render(<Options picker={picker} onPick={onPick} />);
  const coffee = screen.getByRole("button", { name: "Coffee" });
  fireEvent.click(coffee);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "No longer available",
  );
  fireEvent.click(coffee);
  await waitFor(() => expect(coffee.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(screen.getByRole("button", { name: /Tea/ }));
  expect(onPick).toHaveBeenCalledTimes(2);
  cleanup();
  render(<Options picker={{ ...picker, open: false }} onPick={onPick} />);
  for (const button of screen.getAllByRole("button"))
    expect(button.hasAttribute("disabled")).toBe(true);
});
