// do-code: an open thread's page asks for the thread's previews and for what is pinned beside
// it when the thread's own stream says they changed, and never by the clock. Left open with
// nothing happening, it asks the server nothing: each of these questions reaches the thread
// itself, and on Cloudflare a thread that is asked by the clock never rests.
import type { ScopedThreadRef } from "@do-code/shared/types";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CallError, Unreached } from "@do-code/client/page";

import { getDoCodeJson } from "./doCodeAsk";
import { useDoCodePanelTabs } from "./DoCodePanels";
import { useDoCodePreviews, type DoCodePreview } from "./DoCodePreview";

const FIVE_MINUTES = 5 * 60_000;
// What the backend was asked, by the operation's old door, and what it answers there: a
// refusal (a status below 500) is a CallError, anything else not answered an Unreached.
const backend = vi.hoisted(() => ({
  asked: [] as string[],
  answers: {} as Record<string, () => Response>,
}));
const asked = backend.asked;
let answers: Record<string, () => Response>;
vi.mock("../../lib/doCodeCalls", () => ({
  callDoor: async (_method: string, path: string) => {
    backend.asked.push(path);
    const response = backend.answers[path]?.() ?? Response.json({});
    if (response.ok) return response.json();
    if (response.status < 500) throw new CallError(path, response.status, "Refused");
    throw new Unreached(path, "Not answered");
  },
}));
const preview = (id: string): DoCodePreview => ({
  id,
  title: id,
  port: 3000,
  url: `https://preview.test/${id}`,
  problem: null,
});

let renderer: ReactTestRenderer | null = null;
const render = (element: React.ReactElement) =>
  act(async () => {
    if (renderer) renderer.update(element);
    else renderer = create(element);
  });
/** Whatever was asked for is answered, and what follows from the answer is drawn. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
const idle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  asked.length = 0;
  answers = backend.answers = {};
  // The hooks listen for the window being looked at again; nothing here looks away.
  const events = new EventTarget();
  vi.stubGlobal("document", Object.assign(events, { visibilityState: "visible" }));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: undefined }));
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("an open thread's previews", () => {
  let seen: ReadonlyArray<DoCodePreview> = [];
  function Probe(props: { threadId: string; mark: string | null | undefined }) {
    seen = useDoCodePreviews(props.threadId, props.mark);
    return null;
  }

  it("are never asked for while the thread says it tracks none", async () => {
    await render(<Probe threadId="t-none" mark={null} />);
    await idle(FIVE_MINUTES);
    expect(asked).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("are asked for once as the page opens and not again in five minutes of nothing, then once when the thread says they changed", async () => {
    const path = "/pages/previews/t-some";
    answers[path] = () => Response.json({ previews: [preview("a")] });
    await render(<Probe threadId="t-some" mark="one" />);
    await settle();
    expect(asked).toEqual([path]);
    expect(seen.map((one) => one.id)).toEqual(["a"]);

    await idle(FIVE_MINUTES);
    expect(asked).toEqual([path]);

    // A second preview is tracked: the thread's stream moves the mark, and the list is asked for.
    answers[path] = () => Response.json({ previews: [preview("a"), preview("b")] });
    await render(<Probe threadId="t-some" mark="two" />);
    await settle();
    expect(asked).toEqual([path, path]);
    expect(seen.map((one) => one.id)).toEqual(["a", "b"]);

    // Both are untracked: nothing is asked, and nothing is shown.
    await render(<Probe threadId="t-some" mark={null} />);
    await idle(FIVE_MINUTES);
    expect(asked).toEqual([path, path]);
    expect(seen).toEqual([]);
  });

  it("are asked for once where the server does not say what the thread tracks", async () => {
    await render(<Probe threadId="t-old" mark={undefined} />);
    await idle(FIVE_MINUTES);
    expect(asked).toEqual(["/pages/previews/t-old"]);
  });
});

describe("what is pinned beside an open thread", () => {
  const ref = { threadId: "t-panels" } as unknown as ScopedThreadRef;
  let tabs: ReadonlyArray<string> = [];
  function Probe(props: { signal: { run: string; panels: string | undefined } | null }) {
    tabs = useDoCodePanelTabs(ref, props.signal);
    return null;
  }
  const panels = "/pages/panels/t-panels";
  const panel = (id: string) => ({
    id,
    title: id,
    updatedAt: 1,
    url: `/pages/${id}`,
    expiresAt: Date.now() + 15 * 60_000,
  });

  it("is asked for once as the page opens and not again in five minutes of nothing, then once when the thread says its panels changed", async () => {
    answers[panels] = () => Response.json({ panels: [] });
    await render(<Probe signal={{ run: "completed", panels: "none" }} />);
    await settle();
    expect(asked).toEqual([panels]);
    expect(tabs).toEqual([]);

    await idle(FIVE_MINUTES);
    expect(asked).toHaveLength(1);

    // The agent pins a page: the thread's stream moves the mark the signal carries.
    answers[panels] = () => Response.json({ panels: [panel("chart")] });
    await render(<Probe signal={{ run: "completed", panels: "pinned" }} />);
    await settle();
    expect(asked).toEqual([panels, panels]);
    expect(tabs).toEqual(["do-code-panel-chart"]);

    await idle(FIVE_MINUTES);
    expect(asked).toHaveLength(2);

    // Its last run moving on asks again; drawn again with nothing moved, it asks nothing.
    await render(<Probe signal={{ run: "running", panels: "pinned" }} />);
    await settle();
    await render(<Probe signal={{ run: "running", panels: "pinned" }} />);
    await settle();
    expect(asked).toHaveLength(3);
  });

  it("is not asked for before the thread is read, and asks nothing of panels a thread says it has none of", async () => {
    const other = { threadId: "t-empty" } as unknown as ScopedThreadRef;
    function Empty(props: { signal: { run: string; panels: string | undefined } | null }) {
      tabs = useDoCodePanelTabs(other, props.signal);
      return null;
    }
    await render(<Empty signal={null} />);
    await settle();
    expect(asked).toEqual([]);
    await render(<Empty signal={{ run: "completed", panels: "" }} />);
    await settle();
    expect(asked).toEqual([]);
    expect(tabs).toEqual([]);
  });
});

describe("a question of the side-channel", () => {
  it("is asked again where the server did not answer, and not where it refused", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    let failures = 2;
    answers["/down"] = () =>
      failures-- > 0 ? new Response("restarting", { status: 503 }) : Response.json({ ok: 1 });
    await expect(getDoCodeJson("/down", wait)).resolves.toEqual({ ok: 1 });
    expect(waits).toEqual([1_000, 4_000]);

    answers["/gone"] = () => new Response("no", { status: 404 });
    await expect(getDoCodeJson("/gone", wait)).resolves.toBeNull();
    expect(asked.filter((path) => path === "/gone")).toHaveLength(1);

    answers["/dead"] = () => new Response("no", { status: 500 });
    await expect(getDoCodeJson("/dead", wait)).rejects.toThrow("/dead was not answered");
    expect(asked.filter((path) => path === "/dead")).toHaveLength(3);
  });
});
