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
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import { parts } from "../agent-chat/src/parts";
import { Account, Activity, BbAccess } from "./app";
import {
  GrokBot,
  type Activity as ActivityState,
  type Attachments,
  type Link,
} from "./contract";
import { LiveAvatar } from "./src/character";
import { ApprovalCard, ChatMessage } from "./src/chat";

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
const bot = {
  id: "leaf",
  name: "Leaf",
  detail: "Helper",
  shape: "blob" as const,
  color: null,
};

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
      bbAccess: () => "off" as const,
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
        bbAccess: () => "off" as const,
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

const approval = {
  source: "Bb · run",
  summary: "Start a thread",
  reason: null,
  caution: "This can’t be undone",
  request: "Bb run {}",
  status: "pending" as const,
};
it("shows a failed reply, what the bot is doing, and neither while it asks", async () => {
  const show = (activity: ActivityState | null, asks = false) =>
    mount(
      () => <Activity threadId="t" working={false} />,
      [
        fakeService(AgentChat, parts),
        fakeService(GrokBot, {
          activity: () => activity,
          profile: () => bot,
          attachments: (): Record<string, Attachments> =>
            asks
              ? { 4: { messageId: "m", caption: "", files: [], approval } }
              : {},
        }),
      ],
    );
  await show({ kind: "failed", message: "Usage limit reached" });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Usage limit reached",
  );
  cleanup();
  const working = {
    kind: "working" as const,
    label: "Creating a game",
    until: Date.now() + 1000,
  };
  await show(working);
  await screen.findByText("Creating a game");
  expect(screen.getByRole("status").querySelector("svg")).toBeTruthy();
  cleanup();
  await show(working, true);
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("lets only the owner answer an approval, once", async () => {
  const onAnswer = vi
    .fn()
    .mockRejectedValueOnce(new Error("No longer open"))
    .mockResolvedValue(true);
  render(<ApprovalCard approval={approval} canAnswer onAnswer={onAnswer} />);
  expect(screen.getByText("Bb run {}")).toBeTruthy();
  expect(screen.getByText("This can’t be undone")).toBeTruthy();
  const deny = screen.getByRole("button", { name: "Don’t allow" });
  fireEvent.click(deny);
  expect((await screen.findByRole("alert")).textContent).toBe("No longer open");
  fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
  await screen.findByText("Allowed once");
  expect(onAnswer.mock.calls).toEqual([[false], [true]]);
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  render(
    <ApprovalCard approval={approval} canAnswer={false} onAnswer={onAnswer} />,
  );
  expect(screen.queryByRole("button")).toBeNull();
});

it("offers the choices of an open question and marks the one that was answered", async () => {
  const choose = vi.fn(async () => true);
  const show = async (answer: string | null, open: boolean) => {
    cleanup();
    const picker = {
      options: [
        { label: "Tea", detail: "Hot" },
        { label: "Coffee", detail: null },
      ],
      answer,
      open,
    };
    await mount(
      () => (
        <ChatMessage
          messageSeq={4}
          Original={() => null}
          threadId="t"
          message={{ id: "m", role: "assistant", createdAt: 1 }}
          previousMessage={null}
          nextMessage={null}
          content="Tea or coffee?"
          actions={null}
        />
      ),
      [
        fakeService(AgentChat, parts),
        fakeService(GrokBot, {
          attachments: (): Record<string, Attachments> => ({
            4: { messageId: "ask", caption: "", files: [], picker },
          }),
          choose,
        }),
      ],
    );
    return screen.findByRole("button", { name: /Coffee/ });
  };
  fireEvent.click(await show(null, true));
  await waitFor(() =>
    expect(choose).toHaveBeenCalledWith(
      "t",
      { messageId: "ask", selection: 1 },
      expect.anything(),
    ),
  );
  expect((await show(null, false)).hasAttribute("disabled")).toBe(true);
  expect((await show("Coffee", false)).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(screen.queryByText(/Answered/)).toBeNull();
  await show("Water", false);
  expect(screen.getByText("Answered: Water")).toBeTruthy();
});

it("draws the bot, looks at the pointer and hops once per click", () => {
  const pink = { ...bot, shape: "teardrop" as const, color: "#ff5eb1" };
  const { container, rerender } = render(
    <LiveAvatar bot={pink} working={false} />,
  );
  const button = screen.getByRole("button", { name: "Make Leaf hop" });
  const drawing = container.querySelector("svg")!;
  expect(drawing.dataset).toMatchObject({ shape: "teardrop", mood: "idle" });
  expect(drawing.style.color).toBe("rgb(255, 94, 177)");
  button.getBoundingClientRect = () => new DOMRect(0, 0, 40, 40);
  fireEvent.pointerMove(button, { clientX: 40, clientY: 20 });
  expect(button.style.getPropertyValue("--look-x")).toBe("15.0px");
  fireEvent.pointerLeave(button);
  expect(button.style.getPropertyValue("--look-x")).toBe("");
  fireEvent.click(button);
  expect(button.dataset.hopping).toBe("true");
  rerender(<LiveAvatar bot={pink} working />);
  expect(drawing.dataset.mood).toBe("working");
});

it("connects bb, opens the approval page and removes access", async () => {
  const approvalUrl = "https://getbb.app/oauth/authorize?state=private";
  const setupBb = vi.fn(async () => ({ approvalUrl }));
  const removeBb = vi.fn(async () => true);
  const show = (access: "off" | "waiting" | "on") =>
    mount(BbAccess, [
      fakeService(GrokBot, { bbAccess: () => access, setupBb, removeBb }),
    ]);
  const slot = await show("off");
  expect(await screen.findByText(/every bot on your account/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Connect to bb" }));
  await waitFor(() =>
    expect(JSON.stringify(slot.inspection.navigateCalls)).toContain(
      approvalUrl,
    ),
  );
  cleanup();
  await show("waiting");
  await screen.findByRole("button", { name: "Open approval page" });
  cleanup();
  await show("on");
  fireEvent.click(await screen.findByRole("button", { name: "Remove access" }));
  await waitFor(() => expect(removeBb).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "Connect to bb" })).toBeNull();
});
