// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { Shell, ThreadsView } from "@get-bb/plugin";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { fakeService } from "@get-bb/plugin/testing";
import { Dots } from "./contract";
import { completeFrame } from "./src/thumbnails";
import { portraitSize } from "./src/orbit";
import * as renderer from "./src/renderer";
import { Avatar, Character } from "./src/character";
import { BbAccess, Reactions, TypingBubble } from "./app";
import { createPhone, Phone } from "./src/phone";
import type { VoiceRequest, BbConnection } from "./contract";
import type { SignalCall } from "./src/voice";
import { ArticlePanel, articleTab } from "./src/article-panel";
import { readArticle } from "./src/article";
import { PostCard, OptionPicker } from "./src/cards";
import { ChatMessage, CallBubble, Media } from "./src/chat";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("registers the Dots presentation, settings and both activity surfaces", async () => {
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const [slot] = addedTo(app, Shell, "agentPresentation");
  expect(slot).toMatchObject({ providerId: "bb--dots", activity: "hidden" });
  expect(addedTo(app, Shell, "appOverlay")).toMatchObject([{ id: "call" }]);
  expect(addedTo(app, ThreadsView, "action")).toMatchObject([
    { id: "call", placement: "header", icon: "DotsPhone" },
  ]);
  expect(slot.message).toBe(ChatMessage);
  expect(slot.timelineFooter).toEqual(expect.any(Function));
  expect(addedTo(app, Shell, "settingsSection")).toMatchObject([
    { id: "account" },
  ]);
  expect(addedTo(app, ThreadsView, "infoSection")).toMatchObject([
    { id: "activity" },
  ]);
  expect(addedTo(app, ThreadsView, "contextItem")).toMatchObject([
    { id: "activity" },
  ]);
});
it("groups neighboring replies without dropping the native actions", async () => {
  const appContext = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const time = new Date(2026, 4, 1, 9).getTime();
  const bubble = (next: number) => (
    <ChatMessage
      messageSeq={1}
      Original={() => null}
      threadId="test"
      previousMessage={null}
      message={{ id: "m", role: "assistant", createdAt: time }}
      nextMessage={{ id: "n", role: "assistant", createdAt: next }}
      content="Hello"
      actions={<button>Copy</button>}
    />
  );
  const options = {
    appContext,
    services: [fakeService(Dots, { attachments: () => ({}) })],
  };
  const show = (next: number) =>
    renderSlot({ component: () => bubble(next) }, {}, options);
  show(time + 1000);
  expect(
    screen.getByText("Hello").parentElement?.hasAttribute("data-continues"),
  ).toBe(true);
  expect(screen.getByRole("button").textContent).toBe("Copy");
  cleanup();
  show(time + 3600000);
  expect(
    screen.getByText("Hello").parentElement?.hasAttribute("data-continues"),
  ).toBe(false);
});

it("replaces old attachment markers with inline images and file downloads on either side", async () => {
  const services = [
    fakeService(Dots, {
      attachments: () => ({
        10: {
          messageId: "brew",
          caption: "Morning brew",
          files: [
            { id: "png", name: "brew.png", preview: true },
            { id: "pdf", name: "recipe.pdf", preview: false },
          ],
        },
        11: {
          messageId: "owner",
          caption: "",
          files: [{ id: "photo", name: "photo.jpg", preview: true }],
        },
      }),
      callHistory: () => ({}),
    }),
  ];
  function Messages() {
    return (
      <>
        {(["assistant", "user"] as const).map((role, i) => (
          <ChatMessage
            key={role}
            messageSeq={10 + i}
            threadId="thread"
            Original={({ children }) => <div>{children ?? "Original"}</div>}
            message={{ role, id: role, createdAt: i }}
            previousMessage={null}
            nextMessage={null}
            content="Morning brew [Attachment]"
            actions={<button>Copy</button>}
          />
        ))}
      </>
    );
  }
  const appContext = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const options = { appContext, services };
  renderSlot({ component: Messages }, {}, options);
  const image = await screen.findByRole("img", { name: "brew.png" });
  expect(image.getAttribute("src")).toBe(
    "/api/v1/plugins/bb--dots/http/attachment?thread=thread&message=brew&file=png",
  );
  expect(image.closest(".dots-chat-bubble")?.textContent).toContain(
    "Morning brew",
  );
  expect(screen.queryByText(/\[Attachment\]/)).toBeNull();
  expect(
    screen
      .getByRole("link", { name: "Download recipe.pdf" })
      .getAttribute("download"),
  ).toBe("recipe.pdf");
  expect(screen.getByRole("img", { name: "photo.jpg" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  fireEvent.error(image);
  expect(screen.getByRole("link", { name: "Download brew.png" })).toBeTruthy();
});

it("opens the matching post beside its thread with local checklist and slider state", async () => {
  const appContext = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const openTab = vi.fn(() => true);
  const blocks = readArticle(
    [
      "## A little shop",
      "",
      "/2 complete",
      "",
      "Count",
      "",
      "> **Slider**",
      "",
      "Unit price",
      "",
      "> **Slider**",
      "",
      "[Reset] [Copy receipt]",
      "",
      "More details",
    ].join("\n"),
    [
      '{@body const items=["Read","Order"]}',
      "{@body const [done,setDone]=DIL.useState([true,false])}",
      "{#each items as item,i}<checkbox>{item}</checkbox>{/each}",
      "{@body const [n,setN]=DIL.useState(2)}",
      "{@body const [p,setP]=DIL.useState(1.5)}",
      "<label>Count</label><slider min={1} max={10} step={1} value={n}/>",
      "<label>Unit price</label><slider min={0.5} max={10} step={0.5} value={p}/>",
      "${(n*p).toFixed(2)}",
    ].join("\n"),
  );
  const media = {
    messageId: "shop",
    caption: "",
    files: [],
    posts: [
      {
        kind: "article" as const,
        title: "Shop",
        subtitle: null,
        image: null,
        url: "https://chatgpt.com/s/t_test",
        blocks,
      },
    ],
  };
  const options = {
    appContext,
    panel: { openTab },
    services: [fakeService(Dots, { attachments: () => ({ 5: media }) })],
  };
  expect(addedTo(appContext, Shell, "tab")).toMatchObject([
    { ...articleTab, component: ArticlePanel },
  ]);
  renderSlot({ component: Media }, { threadId: "t", media }, options);
  const params = { messageId: "shop", index: 0 };
  fireEvent.click(screen.getByRole("button", { name: "Shop" }));
  expect(openTab).toHaveBeenCalledWith({
    tab: articleTab,
    title: "Shop",
    params,
  });
  renderSlot(
    { component: ArticlePanel },
    { threadId: "t", environment: null, params },
    options,
  );
  expect(await screen.findByText("## A little shop")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Order" }));
  expect(screen.getByText("2/2 complete")).toBeTruthy();
  expect(screen.getByText("$3.00")).toBeTruthy();
  fireEvent.change(screen.getByRole("slider", { name: "Count" }), {
    target: { value: "4" },
  });
  expect(screen.getByText("$6.00")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  expect(screen.getByText("$3.00")).toBeTruthy();
  expect(screen.getByText("More details")).toBeTruthy();
});

it("shows the card labels even when a thumbnail fails and links the article preview", () => {
  const image = "https://images.openai.com/static-rsc-4/test";
  const item = { title: "Tea", image, detail: "Hot", emoji: null };
  const { container } = render(
    <>
      <PostCard post={{ kind: "carousel", items: [item] }} />
      <PostCard
        post={{
          kind: "list",
          items: [{ ...item, title: "Milk", emoji: "🥛", image: null }],
        }}
      />
      <PostCard
        post={{
          kind: "article",
          title: "Menu",
          subtitle: "Read more",
          url: "https://chatgpt.com/s/t_demo",
          image,
        }}
      />
    </>,
  );
  fireEvent.error(container.querySelector("img")!);
  expect(screen.getByText("Tea")).toBeTruthy();
  expect(screen.getByText("🥛")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Menu/ }).getAttribute("href")).toBe(
    "https://chatgpt.com/s/t_demo",
  );
});

it("only sends on a click and locks the choices once the Dot has a selection", async () => {
  const pick = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValue(true);
  const view = (selected: number | null) => (
    <OptionPicker
      picker={{ options: ["Hot", "Cold"], selected }}
      onPick={pick}
    />
  );
  const { rerender } = render(view(null));
  expect(pick).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Hot" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cold" }));
  await screen.findByRole("button", { name: "Cold", pressed: true });
  expect(pick).toHaveBeenLastCalledWith(1);
  rerender(view(0));
  expect(
    screen.getByRole("button", { name: "Hot", pressed: true }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cold" }));
  expect(pick).toHaveBeenCalledTimes(2);
});

it("requires the experiment and selects a Dot from Settings", async () => {
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const [slot] = addedTo(app, Shell, "settingsSection");
  const list = vi.fn(() => [
    { id: "leaf", name: "Leaf", shared: false, primary: true, paused: false },
  ]);
  const add = vi.fn(() => ({ threadId: "new" }));
  const services = [
    fakeService(Dots, {
      status: () => ({ connected: true, waiting: false, error: null }),
      links: () => ({}),
      list,
      add,
    }),
  ];
  renderSlot(slot, {}, { services });
  expect(await screen.findByText(/Settings → Experiments/)).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
  cleanup();
  renderSlot(slot, {}, { services, experiments: ["dots"] });
  fireEvent.click(await screen.findByText("Add to threads"));
  await waitFor(() => expect(add).toHaveBeenCalled());
  expect(add.mock.calls[0]).toContain("leaf");
});

it("keeps the fallback without a supported browser renderer", () => {
  const view = render(
    <Character portrait="YWJj" name="Test" live>
      <span>Fallback</span>
    </Character>,
  );
  expect(screen.getByText("Fallback")).toBeTruthy();
  expect(view.container.querySelector("iframe")).toBeNull();
  expect(view.container.querySelector("canvas")?.hidden).toBe(true);
});

it("rejects empty and partial readbacks between valid avatar frames", () => {
  const rgba = new Uint8ClampedArray(portraitSize * portraitSize * 4);
  expect(completeFrame(rgba)).toBe(false);
  rgba.fill(255, 0, portraitSize * 4);
  expect(completeFrame(rgba)).toBe(false);
  rgba.fill(255, 0, portraitSize * portraitSize);
  expect(completeFrame(rgba)).toBe(true);
  expect(completeFrame(rgba.subarray(0, rgba.length - 4))).toBe(false);
  rgba.fill(0);
  expect(completeFrame(rgba)).toBe(false);
});

it("displays emoji reactions and an accessible typing pulse, and removes both cleanly", () => {
  const view = render(
    <>
      <Reactions values={["😎"]} />
      <TypingBubble />
    </>,
  );
  expect(screen.getByRole("img").textContent).toBe("😎");
  expect(
    screen.getByRole("status").querySelector(".dots-chat-bubble"),
  ).not.toBeNull();
  expect(screen.getByRole("status").textContent).toBe("");
  expect(screen.getByRole("status").querySelectorAll("i")).toHaveLength(3);
  view.rerender(<Reactions values={[]} />);
  expect(view.container.childElementCount).toBe(0);
});

function fakeAudio() {
  const track = { enabled: true, stop: vi.fn() };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const capture = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: capture } });
  const send = vi.fn();
  const close = vi.fn();
  const play = vi.fn(async () => {});
  const pause = vi.fn();
  const channel = {
    readyState: "open",
    send,
    close: vi.fn(),
    onmessage: (_: { data: string }) => {},
  };
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal(
    "Audio",
    class {
      play = play;
      pause = pause;
    },
  );
  const offer = "mock-offer";
  const answer = "mock-answer";
  const description = vi.fn();
  const transceiver = vi.fn();
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      connectionState = "connected";
      close = close;
      addTransceiver = transceiver;
      createDataChannel = () => channel;
      createOffer = async () => ({ sdp: offer });
      setLocalDescription = vi.fn();
      ontrack = (_: unknown) => {};
      async setRemoteDescription(value: unknown) {
        description(value);
        this.ontrack({ track: { kind: "audio" } });
      }
    },
  );
  const signal = vi.fn<SignalCall>(async (input: VoiceRequest) =>
    input.action === "start" ? { answer } : {},
  );
  const report = vi.fn();
  const phone = createPhone(signal, report);
  const open = vi.fn();
  const dot = {
    id: "leaf",
    name: "Leaf",
    shared: false,
    paused: false,
    primary: true,
  };
  const unregister = phone.register("thread", dot);
  function Header() {
    const targets = phone.useTargets();
    return targets.has("thread") ? (
      <button onClick={() => phone.start("thread")}>Call Leaf</button>
    ) : null;
  }
  const view = render(
    <>
      <Header />
      <Phone phone={phone} open={open} />
    </>,
  );
  function click(name: string) {
    fireEvent.click(screen.getByRole("button", { name }));
  }
  return {
    track,
    unregister,
    phone,
    open,
    capture,
    play,
    pause,
    close,
    channel,
    description,
    transceiver,
    signal,
    report,
    click,
    view,
    stream,
  };
}
it("calls only on click, plays incoming audio, mutes and releases both ends", async () => {
  const f = fakeAudio();
  expect(f.capture).not.toHaveBeenCalled();
  f.click("Call Leaf");
  await screen.findByRole("timer");
  expect(f.transceiver).toHaveBeenCalledWith(f.track, {
    direction: "sendrecv",
  });
  expect(f.description).toHaveBeenCalledWith({
    type: "answer",
    sdp: "mock-answer",
  });
  expect(f.play).toHaveBeenCalledOnce();
  expect(f.signal.mock.calls.map(([i]) => i.action)).toEqual([
    "start",
    "attach",
  ]);
  f.click("Mute microphone");
  expect(f.track.enabled).toBe(false);
  f.click("Unmute microphone");
  expect(f.track.enabled).toBe(true);
  f.click("End call");
  expect(f.channel.send).toHaveBeenCalledWith(
    expect.stringContaining("application.call.user_hangup"),
  );
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.pause).toHaveBeenCalledOnce();
  expect(f.signal).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "stop",
      handle: f.signal.mock.calls[0][0].handle,
    }),
  );
  expect(f.report).not.toHaveBeenCalled();
});
it("drops a late microphone grant after cancellation without dialing", async () => {
  const f = fakeAudio();
  const grant = Promise.withResolvers<typeof f.stream>();
  f.capture.mockReturnValueOnce(grant.promise);
  f.click("Call Leaf");
  f.click("End call");
  await act(async () => grant.resolve(f.stream));
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(f.signal).not.toHaveBeenCalled();
});
it("reports denied microphone access without contacting the service", async () => {
  const f = fakeAudio();
  f.capture.mockRejectedValueOnce(
    new DOMException("denied", "NotAllowedError"),
  );
  f.click("Call Leaf");
  await waitFor(() =>
    expect(f.report).toHaveBeenCalledWith(
      expect.stringContaining("microphone access"),
    ),
  );
  expect(f.signal).not.toHaveBeenCalled();
});
it.each(["remote", "unmount"])(
  "closes the microphone on %s",
  async (reason) => {
    const f = fakeAudio();
    f.click("Call Leaf");
    await screen.findByRole("timer");
    if (reason === "remote")
      act(() =>
        f.channel.onmessage({
          data: JSON.stringify({ type: "session.closed" }),
        }),
      );
    else f.view.unmount();
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
  },
);

it("closes the microphone and displays ChatGPT’s sanitized refusal", async () => {
  const f = fakeAudio();
  f.signal.mockResolvedValueOnce({ error: "Calling is unavailable." });
  f.click("Call Leaf");
  await waitFor(() =>
    expect(f.report).toHaveBeenCalledWith("Calling is unavailable."),
  );
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(f.play).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});
it("stops on a lost call lease even when the request hangs", async () => {
  vi.useFakeTimers();
  const f = fakeAudio();
  f.click("Call Leaf");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(f.play).toHaveBeenCalledOnce();
  f.signal.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => vi.advanceTimersByTimeAsync(31000));
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(f.report).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
});

it("keeps the call and mute state across thread changes, and jumps back to the caller", async () => {
  const f = fakeAudio();
  f.click("Call Leaf");
  await screen.findByRole("timer");
  f.click("Mute microphone");
  act(() => {
    f.unregister();
    f.phone.register("second", {
      id: "fern",
      name: "Fern",
      shared: false,
      paused: false,
      primary: false,
    });
    f.phone.start("second");
  });
  expect(
    screen.getByRole("complementary", { name: "Voice call with Leaf" }),
  ).toBeTruthy();
  expect(f.capture).toHaveBeenCalledOnce();
  expect(f.track.enabled).toBe(false);
  expect(f.track.stop).not.toHaveBeenCalled();
  f.click("Leaf");
  expect(f.open).toHaveBeenCalledWith("thread");
  f.click("End call");
  expect(f.track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.queryByRole("button", { name: "Call Leaf" })).toBeNull();
});
it("keeps a shimmer while waiting for the profile and until the first portrait frame", () => {
  vi.stubGlobal("ImageData", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  let draw: ((live: boolean) => void) | undefined;
  const detach = vi.fn();
  vi.spyOn(renderer, "attach").mockImplementation((view) => {
    draw = view.drawn;
    return detach;
  });
  const view = render(<Avatar />);
  expect(view.container.querySelector(".dots-shimmer")).not.toBeNull();
  const dot = {
    id: "leaf",
    name: "Leaf",
    shared: false,
    paused: false,
    primary: true,
    portrait: "YWJj",
  };
  view.rerender(<Avatar dot={dot} live />);
  expect(view.container.querySelector(".dots-shimmer")).not.toBeNull();
  expect(view.container.querySelector("svg")).toBeNull();
  expect(view.container.querySelector("canvas")?.hidden).toBe(true);
  act(() => draw?.(false));
  expect(view.container.querySelector(".dots-shimmer")).toBeNull();
  expect(view.container.querySelector("canvas")?.hidden).toBe(false);
  act(() => draw?.(true));
  expect(screen.getByRole("button", { name: "Make Leaf wave" })).toBeTruthy();
  view.unmount();
  expect(detach).toHaveBeenCalledOnce();
});

it("lets the card move without leaving the viewport or interrupting audio", async () => {
  const f = fakeAudio();
  f.click("Call Leaf");
  await screen.findByRole("timer");
  const card = screen.getByRole("complementary");
  const grip = card.querySelector(".dots-call-grip")!;
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
    new DOMRect(200, 40, 234, 102),
  );
  Object.defineProperty(grip.parentElement!, "setPointerCapture", {
    value: vi.fn(),
  });
  const pointer = { isPrimary: true, button: 0, pointerId: 1 };
  fireEvent.pointerDown(grip, { ...pointer, clientX: 415, clientY: 54 });
  fireEvent.pointerMove(grip, { ...pointer, clientX: 12, clientY: 9999 });
  expect(card.style.left).toBe("8px");
  expect(card.style.top).toBe(window.innerHeight - 102 - 8 + "px");
  expect(f.track.stop).not.toHaveBeenCalled();
  f.click("End call");
});

it("exposes the native right-hand action only while an eligible Dot header is open", async () => {
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const [action] = addedTo(app, ThreadsView, "action");
  const Header = addedTo(app, Shell, "agentPresentation")[0].threadHeader!;
  const Overlay = addedTo(app, Shell, "appOverlay")[0].component;
  const services = [
    fakeService(Dots, {
      status: () => ({ connected: true, waiting: false, error: null }),
      profile: (thread) => ({
        id: "leaf",
        name: "Leaf",
        shared: thread === "shared",
        paused: false,
        primary: true,
      }),
    }),
  ];
  function Page({ thread }: { thread: string }) {
    const targets = action.useData?.({ threads: [], threadIds: [] });
    return (
      <>
        <Header key={thread} threadId={thread} />
        <Overlay />
        <span>
          {targets instanceof Map && targets.has(thread)
            ? "callable"
            : "unavailable"}
        </span>
      </>
    );
  }
  const options = { appContext: app, services, experiments: ["dots"] };
  const view = renderSlot({ component: Page }, { thread: "personal" }, options);
  expect(await screen.findByText("callable")).toBeTruthy();
  view.unmount();
  renderSlot({ component: Page }, { thread: "shared" }, options);
  await screen.findByTitle("Leaf");
  expect(screen.getByText("unavailable")).toBeTruthy();
});

it("replaces the pending call status in the same bubble and omits missing durations", () => {
  const detail = {
    calls: [{ label: "Call ended" as const, duration: "0:22" }],
    pending: true,
    summary: "",
  };
  const view = render(<CallBubble detail={detail} />);
  const label = screen.getByText("Call ended");
  expect(label.textContent).toBe("Call ended · 0:22");
  expect(screen.getByRole("status")).toBeTruthy();
  view.rerender(
    <CallBubble
      detail={{ ...detail, pending: false, summary: "Final recap." }}
    />,
  );
  expect(screen.getByText("Call ended")).toBe(label);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Final recap.")).toBeTruthy();
  view.rerender(
    <CallBubble
      detail={{
        calls: [{ label: "Call failed", duration: null }],
        pending: false,
        summary: "",
      }}
    />,
  );
  expect(view.container.textContent).toBe("Call failed");
});

it("delegates user messages to bb and changes only the body of the matching call", async () => {
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const [slot] = addedTo(app, Shell, "agentPresentation");
  const Message = slot.message!;
  const services = [
    fakeService(Dots, {
      attachments: () => ({}),
      callHistory: () => ({
        "12": {
          calls: [{ label: "Call ended" as const, duration: "0:11" }],
          pending: false,
          summary: "Recap",
        },
      }),
    }),
  ];
  function Messages() {
    return (
      <>
        {[11, 12].map((seq) => (
          <Message
            key={seq}
            messageSeq={seq}
            threadId="demo"
            message={{ role: "user", id: String(seq), createdAt: 0 }}
            previousMessage={null}
            nextMessage={null}
            content="Native text"
            actions={null}
            Original={({ children }) => (
              <div>
                {children ?? "Body " + seq}
                <button>Menu</button>
              </div>
            )}
          />
        ))}
      </>
    );
  }
  const options = { appContext: app, services, experiments: ["dots"] };
  renderSlot({ component: Messages }, {}, options);
  expect(await screen.findByText("Recap")).toBeTruthy();
  expect(screen.getByText("Body 11")).toBeTruthy();
  expect(screen.queryByText("Body 12")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Menu" })).toHaveLength(2);
});

it("opens approval on demand and never exposes the private link in Info", async () => {
  const authorizationUrl = "https://getbb.app/oauth/authorize?state=private";
  let connection: BbConnection = { status: "disconnected" };
  const setupBb = vi.fn(() => {
    connection = {
      status: "pending",
      step: "approve",
      url: "https://example.getbb.app/mcp",
    };
    return { status: "authorize" as const, authorizationUrl };
  });
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const services = [
    fakeService(Dots, { bbConnection: () => connection, setupBb }),
  ];
  const options = { appContext: app, services, experiments: ["dots"] };
  const slot = renderSlot(
    { component: BbAccess },
    { threadId: "dot" },
    options,
  );
  const button = await screen.findByRole("button", { name: "Connect to bb" });
  expect(slot.navigateCalls).toEqual([]);
  fireEvent.click(button);
  expect(await screen.findByText("Open approval page")).toBeTruthy();
  expect(slot.navigateCalls).toEqual([
    { method: "openUrl", url: authorizationUrl },
  ]);
  expect(document.body.innerHTML).not.toContain("state=private");
  expect(screen.queryByText(/Copy URL/)).toBeNull();
  fireEvent.click(screen.getByText("Open approval page"));
  expect(slot.navigateCalls).toHaveLength(2);
  connection = { status: "connected" };
  fireEvent.click(screen.getByText("Check connection"));
  await waitFor(() =>
    expect(screen.queryByText("Open approval page")).toBeNull(),
  );
  expect(setupBb).toHaveBeenCalledOnce();
});

it("offers manual OAuth setup when registration is unavailable and hides access after authorization", async () => {
  const url = "https://example.getbb.app/mcp";
  let connection: BbConnection = { status: "disconnected" };
  const setupBb = vi.fn(
    () =>
      (connection = {
        status: "pending" as const,
        step: "manual" as const,
        url,
      }),
  );
  const app = await loadPluginApp(() => import("./app"), {
    pluginId: "bb--dots",
  });
  const services = [
    fakeService(Dots, { bbConnection: () => connection, setupBb }),
  ];
  const options = { appContext: app, services, experiments: ["dots"] };
  renderSlot({ component: BbAccess }, { threadId: "dot" }, options);
  const button = await screen.findByRole("button", { name: "Connect to bb" });
  expect(setupBb).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByText(url)).toBeTruthy();
  const link = screen.getByRole("link", { name: /Copy URL & open ChatGPT/ });
  expect(link.getAttribute("href")).toBe("https://chatgpt.com/plugins");
  expect(link.getAttribute("rel")).toContain("noreferrer");
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  link.addEventListener("click", (event) => event.preventDefault());
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(writeText).toHaveBeenCalledWith(url);
  expect(await screen.findByText("Copied")).toBeTruthy();
  fireEvent.click(link);
  expect((await screen.findByRole("alert")).textContent).toContain("manually");
  expect(screen.getByText(url)).toBeTruthy();
  expect(screen.queryByText("Connect to bb")).toBeNull();
  connection = { status: "connected" };
  fireEvent.click(screen.getByText("Check connection"));
  await waitFor(() => expect(screen.queryByText(url)).toBeNull());
  expect(screen.queryByText("Connect to bb")).toBeNull();
  expect(setupBb).toHaveBeenCalledOnce();
});
