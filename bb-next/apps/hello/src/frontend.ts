/**
 * Hello's frontend: the greeting and who you are, a form to change the greeting, a counter that
 * changes live, a page with the echo socket and the ticks of the raw route `/echo`, what the
 * sandbox did, and the state of the frame's connection. Routes `/`, `/live` and `/sandbox`, kept
 * in memory and told to the shell.
 */
import { BbError, connect } from "@bb-next/app-kit/frontend";
import type { HelloApi } from "./api.ts";

const bb = await connect();
const hello = bb.api<HelloApi>("app.bb.hello");
const page = document.getElementById("page")!;

// The frame's link to the platform, shown beside the links (and logged, for the tests).
bb.onState((state) => {
  document.getElementById("connection")!.textContent = state === "live" ? "" : `(${state})`;
  console.log(`hello: connection ${state}`);
});

const element = (tag: string, text = "", attributes: Record<string, string> = {}) => {
  const node = document.createElement(tag);
  node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};

const explain = (failure: unknown) =>
  failure instanceof BbError ? `${failure.name}: ${failure.message}` : String(failure);

/** Whatever the current page holds open, closed when the page changes. */
let leave: Array<() => void> = [];
/** Counts the pages shown: a page still loading when another is shown paints nothing. */
let shown = 0;

const sandboxReport = () => {
  let storage: string;
  try {
    localStorage.setItem("probe", "1");
    storage = "allowed (it should not be)";
  } catch (error) {
    storage = `blocked (${(error as Error).name})`;
  }
  return [`Origin: ${self.origin}`, `localStorage: ${storage}`];
};

const showGreeting = async (current: () => boolean) => {
  const count = element("strong", "", { id: "count" });
  // Subscribe first, then read: no change between the two is missed.
  let latest = -1;
  const showCount = (value: number) => {
    if (value < latest) return;
    latest = value;
    count.textContent = String(value);
  };
  const unsubscribe = await hello.subscribe(
    "counter",
    undefined,
    (event) => showCount(event.value),
    {
      // Events were missed (the platform restarted, or this frame was away too long): read the
      // count again. The subscription is already back, so nothing after this read is missed.
      onGone: () => void hello.call("count", {}).then((now) => showCount(now.value)),
    },
  );
  if (!current()) return unsubscribe();
  leave.push(unsubscribe);
  const [{ greeting }, me, now] = await Promise.all([
    hello.call("greeting", {}),
    hello.call("whoami", {}),
    hello.call("count", {}),
  ]);
  if (!current()) return;
  showCount(now.value);
  const heading = element("h1", greeting, { id: "greeting" });
  const who = element("p", `You are ${me.name} (${me.role}).`);
  const form = element("form");
  const input = element("input", "", { name: "greeting", "aria-label": "New greeting" });
  const error = element("p", "", { class: "error", role: "alert" });
  form.append(input, " ", element("button", "Change the greeting", { type: "submit" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    try {
      const result = await hello.call("greet", { greeting: (input as HTMLInputElement).value });
      heading.textContent = result.greeting;
    } catch (failure) {
      error.textContent = explain(failure);
    }
  });
  const add = element("button", "Add one", { type: "button" });
  add.addEventListener("click", () => {
    hello.call("increment", {}).catch((failure) => (error.textContent = explain(failure)));
  });
  const counter = element("p", "Count: ");
  counter.append(count, " ", add);
  page.replaceChildren(heading, who, form, counter, error);
};

const showLive = async (current: () => boolean) => {
  const ticks = element("p", "Ticks: none yet", { id: "ticks" });
  const replies = element("ul", "", { id: "replies" });
  const error = element("p", "", { class: "error", role: "alert" });
  const form = element("form");
  const input = element("input", "", { name: "message", "aria-label": "Message" });
  form.append(input, " ", element("button", "Send", { type: "submit" }));
  page.replaceChildren(element("h1", "Live"), ticks, form, replies, error);

  // The ticks: a stream of server-sent events, read from the raw route as it arrives.
  const stop = new AbortController();
  leave.push(() => stop.abort());
  void (async () => {
    try {
      const response = await bb.raw().fetch("/echo/ticks", { signal: stop.signal });
      if (!response.ok) throw new Error(`The ticks answered ${response.status}.`);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += value;
        const frames = buffered.split("\n\n");
        buffered = frames.pop()!;
        const last = frames.at(-1);
        if (last !== undefined) {
          ticks.textContent = `Ticks: ${JSON.parse(last.slice("data: ".length)).tick}`;
        }
      }
    } catch (failure) {
      if (!stop.signal.aborted) error.textContent = explain(failure);
    }
  })();

  // The echo socket. The page is loaded once it has opened (or failed to): one that opens
  // once the person has gone elsewhere is closed at once.
  const socket = await bb.raw().socket("/echo");
  await new Promise((settled) => {
    socket.addEventListener("open", settled, { once: true });
    socket.addEventListener("close", settled, { once: true });
  });
  if (!current()) return socket.close();
  leave.push(() => socket.close());
  socket.addEventListener("message", (event) =>
    replies.append(element("li", `Echo: ${event.data}`)),
  );
  socket.addEventListener("close", () => replies.append(element("li", "The socket closed.")));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    socket.send((input as HTMLInputElement).value);
  });
};

/**
 * Shows the page at `path`. A page whose loading ends once another has been shown changes
 * nothing, its title included; either way it is logged (for the tests): `hello: shown <path>`,
 * or `hello: dropped <path>`.
 */
const show = async (path: string) => {
  for (const done of leave) done();
  leave = [];
  const mine = ++shown;
  const current = () => mine === shown;
  let title = "Hello";
  try {
    if (path === "/sandbox") {
      page.replaceChildren(
        element("h1", "Sandbox"),
        ...sandboxReport().map((line) => element("p", line)),
      );
      title = "Hello: sandbox";
    } else if (path === "/live") {
      await showLive(current);
      title = "Hello: live";
    } else {
      await showGreeting(current);
    }
  } finally {
    if (!current()) console.log(`hello: dropped ${path}`);
  }
  if (!current()) return;
  bb.setTitle(title);
  console.log(`hello: shown ${path}`);
};

for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-route]")) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const path = link.dataset["route"]!;
    bb.navigate(path);
    void show(path);
  });
}
bb.onNavigate((path) => void show(path));

/**
 * The first page, read again while its backend cannot answer yet: when the platform comes back
 * after a restart it answers at once, and the frame can load before Hello's backend is ready.
 * Once the person has gone to another page, it is not read again.
 */
const first = ["/sandbox", "/live"].includes(bb.path) ? bb.path : "/";
for (let attempt = 1; ; attempt++) {
  const before = shown;
  /** No other page has been shown since this attempt began. */
  const stayed = () => shown === before + 1;
  try {
    await show(first);
    break;
  } catch (failure) {
    if (!stayed()) break;
    if (!(failure instanceof BbError) || failure.status < 500 || attempt === 10) throw failure;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (!stayed()) {
      console.log(`hello: dropped ${first}`);
      break;
    }
  }
}
