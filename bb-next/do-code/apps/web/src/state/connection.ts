// do-code: the page's one connection, to the server it was loaded from (`@do-code/client`'s
// connection), as atoms. The server is known once the page knows someone is signed in (a
// signed-out page connects to nothing); then the connection asks the gateway who is signed in
// and holds what the page follows for them (`Page.hold`), and tries again, with the same
// waits as before, whenever the page loses the gateway. What the page says of it ("reconnecting",
// "offline", "Can't reach the server") is made from its state here. See
// DESIGN.md, "The seam".
import {
  createConnection,
  presentConnection,
  type Connection,
  type ConnectionPresentation,
  type ConnectionState,
  type NetworkStatus,
} from "@do-code/client/connection";
import { Atom } from "effect/reactivity";

import { doCodeSignedIn } from "../doCodeSession";
import { readPrimaryEnvironmentTarget } from "../environments/primary/target";
import { startBackgroundActivityReporter } from "../lib/backgroundActivityReporter";
import { thisPage } from "../page";

/** The server this page talks to: the one it was served from. */
export interface PageServer {
  readonly label: string;
  readonly httpBaseUrl: string;
}

export interface PageServerState {
  /** Whether the page has begun looking for its server. */
  readonly isReady: boolean;
  /** The server, once the page knows someone is signed in to it. */
  readonly server: PageServer | null;
}

const LABEL = "Do Code";

/** How the connection stands before there is one. */
export const AVAILABLE_CONNECTION_STATE: ConnectionState = Object.freeze({
  desired: false,
  network: "unknown",
  phase: "available",
  attempt: 0,
  generation: 0,
  lastFailure: null,
  retryAt: null,
});

function networkNow(): NetworkStatus {
  if (typeof navigator === "undefined") return "unknown";
  return navigator.onLine ? "online" : "offline";
}

let serverState: PageServerState = { isReady: false, server: null };
let connection: Connection | undefined;
let paused = false;
let started = false;
const serverListeners = new Set<() => void>();
const stateListeners = new Set<() => void>();

function setServer(next: PageServerState) {
  serverState = next;
  for (const listener of [...serverListeners]) listener();
}

/** `change` also fires for bandwidth and latency estimates on the same network: only a new type counts. */
function onNetworkPathChange(listener: () => void) {
  const network = (
    navigator as Navigator & {
      readonly connection?: EventTarget & { readonly type?: string };
    }
  ).connection;
  if (network?.type === undefined) return;
  let previous = network.type;
  network.addEventListener("change", () => {
    const type = network.type;
    if (type === undefined || type === previous) return;
    previous = type;
    listener();
  });
}

function connect(server: PageServer) {
  const made = createConnection({
    label: server.label,
    open: () => thisPage().hold(),
    network: networkNow,
    desired: !paused,
  });
  connection = made;
  made.subscribe(() => {
    for (const listener of [...stateListeners]) listener();
  });
  thisPage().onDropped(() => made.lost());
  window.addEventListener("online", () => made.networkChanged("online"));
  window.addEventListener("offline", () => made.networkChanged("offline"));
  // Coming back to the page, or a new network path, tries again at once.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") made.wakeup();
  });
  onNetworkPathChange(() => made.wakeup());
  for (const listener of [...stateListeners]) listener();
}

/** Look for the server, once, the first time anything asks how the connection stands. */
function start() {
  if (started || typeof window === "undefined" || window.location === undefined) return;
  started = true;
  setServer({ isReady: true, server: null });
  void (async () => {
    const target = (() => {
      try {
        return readPrimaryEnvironmentTarget();
      } catch {
        return null;
      }
    })();
    // A signed-out page has no server to connect to, so the sign-in page asks nothing of it.
    if (target === null || !(await doCodeSignedIn())) return;
    const server = { label: LABEL, httpBaseUrl: target.target.httpBaseUrl };
    setServer({ isReady: true, server });
    startBackgroundActivityReporter((looking) => thisPage().attend(looking));
    connect(server);
  })();
}

/** The page's server: whether it is known yet, and where it is. */
export const pageServerAtom = Atom.make((get): PageServerState => {
  const update = () => get.setSelf(serverState);
  serverListeners.add(update);
  get.addFinalizer(() => serverListeners.delete(update));
  start();
  return serverState;
}).pipe(Atom.keepAlive, Atom.withLabel("do-code-page-server"));

/** How the page's connection stands. */
export const connectionStateAtom = Atom.make((get): ConnectionState => {
  const update = () => get.setSelf(connection?.state() ?? AVAILABLE_CONNECTION_STATE);
  stateListeners.add(update);
  get.addFinalizer(() => stateListeners.delete(update));
  start();
  return connection?.state() ?? AVAILABLE_CONNECTION_STATE;
}).pipe(Atom.keepAlive, Atom.withLabel("do-code-connection-state"));

const samePresentation = (left: ConnectionPresentation, right: ConnectionPresentation) =>
  left.phase === right.phase && left.error === right.error;

/** What the page says of its connection: null while it knows no server. */
export const connectionPresentationAtom = Atom.make((get): ConnectionPresentation | null => {
  if (get(pageServerAtom).server === null) return null;
  const next = presentConnection(get(connectionStateAtom));
  const previous = get.self<ConnectionPresentation | null>();
  return previous._tag === "Some" &&
    previous.value !== null &&
    samePresentation(previous.value, next)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("do-code-connection-presentation"));

/** Try again now, from the first wait. */
export function retryConnectionNow(): void {
  connection?.retryNow();
}

/**
 * Let go of the connection for now, or take it up again: a page hidden a while lets go, so the
 * server's end of what it follows can sleep (HiddenPause.tsx).
 */
export function setConnectionPaused(next: boolean): void {
  paused = next;
  connection?.setDesired(!next);
}
