// do-code: an open thread's page asks for the thread's previews and for what is pinned beside
// it when the thread's own stream says they changed, and never by the clock. Left open with
// nothing happening, it asks the server nothing: each of these questions reaches the thread
// itself, and on Cloudflare a thread that is asked by the clock never rests.
import type { ScopedThreadRef } from "@do-code/shared/types";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { getDoCodeJson } from "./doCodeAsk";
import { useDoCodePanelTabs } from "./DoCodePanels";
import { useDoCodePreviews, type DoCodePreview } from "./DoCodePreview";

const FIVE_MINUTES = 5 * 60_000;
const asked: string[] = [];
let answers: Record<string, () => Response>;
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
  answers = {};
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return answers[path]?.() ?? Response.json({});
  });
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
    const path = "/api/v1/pages/previews/t-some";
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
    expect(asked).toEqual(["/api/v1/pages/previews/t-old"]);
  });
});

describe("what is pinned beside an open thread", () => {
  const ref = { threadId: "t-panels" } as unknown as ScopedThreadRef;
  let tabs: ReadonlyArray<string> = [];
  function Probe(props: { signal: { run: string; panels: string | undefined } | null }) {
    tabs = useDoCodePanelTabs(ref, props.signal);
    return null;
  }
  const panels = "/api/v1/pages/panels/t-panels";
  const pages = "/api/v1/pages/plugins?threadId=t-panels";
  const panel = (id: string) => ({
    id,
    title: id,
    updatedAt: 1,
    url: `/pages/${id}`,
    expiresAt: Date.now() + 15 * 60_000,
  });

  it("is asked for once as the page opens and not again in five minutes of nothing, then once when the thread says its panels changed", async () => {
    answers[panels] = () => Response.json({ panels: [] });
    answers[pages] = () => Response.json({ pages: [] });
    await render(<Probe signal={{ run: "completed", panels: "none" }} />);
    await settle();
    expect(asked.toSorted()).toEqual([panels, pages]);
    expect(tabs).toEqual([]);

    await idle(FIVE_MINUTES);
    expect(asked).toHaveLength(2);

    // The agent pins a page: the thread's stream moves the mark the signal carries.
    answers[panels] = () => Response.json({ panels: [panel("chart")] });
    await render(<Probe signal={{ run: "completed", panels: "pinned" }} />);
    await settle();
    expect(asked.toSorted()).toEqual([panels, panels, pages, pages]);
    expect(tabs).toEqual(["do-code-panel-chart"]);

    await idle(FIVE_MINUTES);
    expect(asked).toHaveLength(4);

    // Its last run moving on (a plugin's tab may follow the status) asks again; drawn again
    // with nothing moved, it asks nothing.
    await render(<Probe signal={{ run: "running", panels: "pinned" }} />);
    await settle();
    await render(<Probe signal={{ run: "running", panels: "pinned" }} />);
    await settle();
    expect(asked).toHaveLength(6);
  });

  it("is not asked for before the thread is read, and asks nothing of panels a thread says it has none of", async () => {
    const other = { threadId: "t-empty" } as unknown as ScopedThreadRef;
    function Empty(props: { signal: { run: string; panels: string | undefined } | null }) {
      tabs = useDoCodePanelTabs(other, props.signal);
      return null;
    }
    answers["/api/v1/pages/plugins?threadId=t-empty"] = () => Response.json({ pages: [] });
    await render(<Empty signal={null} />);
    await settle();
    expect(asked).toEqual([]);
    await render(<Empty signal={{ run: "completed", panels: "" }} />);
    await settle();
    expect(asked).toEqual(["/api/v1/pages/plugins?threadId=t-empty"]);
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
