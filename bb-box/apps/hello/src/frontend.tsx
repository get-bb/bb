/**
 * Hello's page, the smallest app page there is (docs/app-page.md): the greeting and who you are,
 * a form to change the greeting, a counter that changes live, a page with the echo socket and
 * the ticks of the raw route `/echo`, what the sandbox did, and the state of the frame's
 * connection. Routes `/`, `/live` and `/sandbox`, kept in memory and told to the shell.
 *
 * For the tests it logs `hello: connection <state>`, and `hello: shown <path>` once a page has
 * all it reads (or `hello: dropped <path>` when the person left it before that).
 */
import { Button } from "@astryxdesign/core/Button";
import { Link } from "@astryxdesign/core/Link";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { BbError, connect } from "@bb-box/app-kit/frontend";
import {
  SessionProvider,
  useCall,
  useConnection,
  useLive,
  useSession,
  useTheme,
} from "@bb-box/app-kit/react";
import { Page, Refusal, Sheet, UiProvider } from "@bb-box/ui";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type { HelloApi } from "./api.ts";

const bb = await connect();
const hello = bb.api<HelloApi>("app.bb.hello");

const explain = (failure: unknown) =>
  failure instanceof BbError
    ? `${failure.name}: ${failure.message}`
    : String(failure);

/** The backend cannot answer yet (it is starting): the first page is read again. */
const forNow = (failure: Error | undefined) =>
  failure instanceof BbError && failure.status >= 500;

/** The page an address shows: its path, without its query and fragment; `/` if it is no page. */
const route = (address: string) => {
  const path = address.replace(/[?#].*$/, "");
  return ["/live", "/sandbox"].includes(path) ? path : "/";
};

// The frame's link to the platform, logged for the tests as it changes: before the shell
// replaces a signed-out frame, so not from a render.
bb.onState((state) => console.log(`hello: connection ${state}`));

function Hello() {
  const session = useSession();
  const [path, setPath] = useState(() => route(session.path));
  useEffect(
    () => session.onNavigate((address) => setPath(route(address))),
    [session],
  );
  const go = (to: string) => {
    session.navigate(to);
    setPath(to);
  };
  return (
    <UiProvider mode={useTheme()}>
      <Sheet>
        {path === "/sandbox" ? (
          <Sandbox nav={<Nav go={go} />} />
        ) : path === "/live" ? (
          <Live nav={<Nav go={go} />} />
        ) : (
          <FirstRead path={path} nav={<Nav go={go} />} />
        )}
      </Sheet>
    </UiProvider>
  );
}

function Nav({ go }: { readonly go: (path: string) => void }) {
  const connection = useConnection();
  const link = (path: string, label: string) => (
    <Link
      href="#"
      onClick={(event) => {
        event.preventDefault();
        go(path);
      }}
    >
      {label}
    </Link>
  );
  return (
    <nav className="hello-nav">
      {link("/", "Greeting")}
      {link("/live", "Live")}
      {link("/sandbox", "Sandbox")}
      <Text type="supporting" color="secondary">
        {connection === "live" ? "" : `(${connection})`}
      </Text>
    </nav>
  );
}

/**
 * Logs whether this page was shown (`ready`) before the person left it, and gives the tab its
 * title then.
 */
const useShown = (path: string, title: string, ready: boolean) => {
  const shown = useRef(false);
  useEffect(() => {
    if (!ready || shown.current) return;
    shown.current = true;
    bb.setTitle(title);
    console.log(`hello: shown ${path}`);
  }, [path, title, ready]);
  useEffect(
    () => () => {
      if (!shown.current) console.log(`hello: dropped ${path}`);
    },
    [path],
  );
};

/** The greeting, read afresh (up to ten times, a second apart) while Hello's backend starts. */
function FirstRead({
  path,
  nav,
}: {
  readonly path: string;
  readonly nav: ReactNode;
}) {
  const [attempt, setAttempt] = useState(1);
  return (
    <Greeting
      key={attempt}
      path={path}
      nav={nav}
      onNotYet={
        attempt < 10
          ? () => setTimeout(() => setAttempt((n) => n + 1), 1000)
          : undefined
      }
    />
  );
}

function Greeting({
  path,
  nav,
  onNotYet,
}: {
  readonly path: string;
  readonly nav: ReactNode;
  readonly onNotYet: (() => void) | undefined;
}) {
  const greeting = useCall(hello, "greeting", {});
  const me = useCall(hello, "whoami", {});
  const count = useLive(
    hello,
    "counter",
    undefined,
    () => hello.call("count", {}),
    (now, event) => (event.value >= now.value ? { value: event.value } : now),
  );
  const [changed, setChanged] = useState<string | undefined>(undefined);
  const [typed, setTyped] = useState("");
  const [refusal, setRefusal] = useState("");
  const failure = greeting.error ?? me.error ?? count.error;
  const notYet = forNow(failure) && onNotYet !== undefined;
  useEffect(() => {
    if (notYet) onNotYet?.();
  }, [notYet, onNotYet]);
  const ready =
    greeting.data !== undefined &&
    me.data !== undefined &&
    count.data !== undefined;
  useShown(path, "Hello", ready);

  const greet = async (event: FormEvent) => {
    event.preventDefault();
    setRefusal("");
    try {
      setChanged((await hello.call("greet", { greeting: typed })).greeting);
    } catch (failure) {
      setRefusal(explain(failure));
    }
  };
  const addOne = () =>
    void hello
      .call("increment", {})
      .catch((failure) => setRefusal(explain(failure)));

  return (
    <Page
      title={
        ready ? (
          <span id="greeting">{changed ?? greeting.data.greeting}</span>
        ) : (
          "Hello"
        )
      }
    >
      {nav}
      {ready && (
        <>
          <Text as="p" type="body">
            You are {me.data.name} ({me.data.role}).
          </Text>
          <form className="hello-row" onSubmit={(event) => void greet(event)}>
            <TextInput
              label="New greeting"
              isLabelHidden
              htmlName="greeting"
              value={typed}
              onChange={setTyped}
            />
            <Button type="submit" label="Change the greeting" />
          </form>
          <div className="hello-row">
            <Text type="body">
              Count: <strong id="count">{count.data.value}</strong>
            </Text>
            <Button label="Add one" variant="secondary" onClick={addOne} />
          </div>
        </>
      )}
      <Refusal>
        {refusal || (failure !== undefined && !notYet ? explain(failure) : "")}
      </Refusal>
    </Page>
  );
}

function Live({ nav }: { readonly nav: ReactNode }) {
  const [ticks, setTicks] = useState<number | undefined>(undefined);
  const [replies, setReplies] = useState<string[]>([]);
  const [refusal, setRefusal] = useState("");
  const [typed, setTyped] = useState("");
  const [socket, setSocket] = useState<WebSocket | undefined>(undefined);
  const [settled, setSettled] = useState(false);
  useShown("/live", "Hello: live", settled);

  // The ticks: a stream of server-sent events, read from the raw route as it arrives.
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const response = await bb
          .raw()
          .fetch("/echo/ticks", { signal: stop.signal });
        if (!response.ok)
          throw new Error(`The ticks answered ${response.status}.`);
        const reader = response
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        let buffered = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered += value;
          const frames = buffered.split("\n\n");
          buffered = frames.pop()!;
          const last = frames.at(-1);
          if (last !== undefined)
            setTicks(JSON.parse(last.slice("data: ".length)).tick);
        }
      } catch (failure) {
        if (!stop.signal.aborted) setRefusal(explain(failure));
      }
    })();
    return () => stop.abort();
  }, []);

  // The echo socket. The page is shown once it has opened (or failed to).
  useEffect(() => {
    let current = true;
    let opened: WebSocket | undefined;
    void bb
      .raw()
      .socket("/echo")
      .then((made) => {
        if (!current) return made.close();
        opened = made;
        const settle = () => current && setSettled(true);
        made.addEventListener("open", settle, { once: true });
        made.addEventListener("close", settle, { once: true });
        made.addEventListener("message", (event) =>
          setReplies((all) => [...all, `Echo: ${event.data}`]),
        );
        made.addEventListener("close", () =>
          setReplies((all) => (current ? [...all, "The socket closed."] : all)),
        );
        setSocket(made);
      });
    return () => {
      current = false;
      opened?.close();
    };
  }, []);

  return (
    <Page title="Live">
      {nav}
      <Text as="p" type="body" id="ticks">
        Ticks: {ticks ?? "none yet"}
      </Text>
      <form
        className="hello-row"
        onSubmit={(event) => {
          event.preventDefault();
          socket?.send(typed);
        }}
      >
        <TextInput
          label="Message"
          isLabelHidden
          htmlName="message"
          value={typed}
          onChange={setTyped}
        />
        <Button type="submit" label="Send" />
      </form>
      <ul id="replies">
        {replies.map((reply, index) => (
          <li key={index}>{reply}</li>
        ))}
      </ul>
      <Refusal>{refusal}</Refusal>
    </Page>
  );
}

/** What the sandbox let this page do. */
function Sandbox({ nav }: { readonly nav: ReactNode }) {
  const [storage] = useState(() => {
    try {
      localStorage.setItem("probe", "1");
      return "allowed (it should not be)";
    } catch (error) {
      return `blocked (${(error as Error).name})`;
    }
  });
  useShown("/sandbox", "Hello: sandbox", true);
  return (
    <Page title="Sandbox">
      {nav}
      <Text as="p" type="body">{`Origin: ${self.origin}`}</Text>
      <Text as="p" type="body">{`localStorage: ${storage}`}</Text>
    </Page>
  );
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider session={bb}>
    <Hello />
  </SessionProvider>,
);
