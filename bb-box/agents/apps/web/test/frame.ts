// The tests' setup. A frame of their own: the page is made over a session that reaches no
// platform (every call is Unavailable, as a frame's is while the platform is away), with Do
// Code's backend installed and serving every operation of its contracts (so a test draws every
// control that an operation allows, as Agents itself has them), so a test
// that draws something reading the page sees Agents' server as not reached, as before it saw
// a gateway that was not there. And what the app keeps (@bb-box/agents-client/frameStorage) is kept in whatever
// `localStorage` the test stands in for the window's, or Chromium's own in a browser test, so
// that a test can seed it and read it back as it did before the app moved off the browser's
// storage. Without one (a unit test that stubs nothing), in memory.
import { BbError, type Session } from "@bb-box/app-kit/frontend";
import { keepFrameStorageInForTests } from "@bb-box/agents-client/frameStorage";
import { catalogOperationName } from "@bb-box/agents-protocol";

import { setFrameForTests } from "../src/frame";
import { DOORS } from "../src/lib/doors.generated";

const away = () =>
  Promise.reject(
    new BbError("Unavailable", "No platform in a test.", 503, "platform"),
  );
setFrameForTests({
  me: { id: "user_1", name: "Ada", email: "ada@example.com", role: "owner" },
  app: { id: "agents", name: "Agents" },
  home: "ws_1",
  workspaces: [
    {
      id: "ws_1",
      name: "Ada's workspace",
      apis: {
        // By their names in the catalog, as the platform says them.
        "app.bb.agents": {
          operations: [
            ...new Set(DOORS.map(([, , op]) => catalogOperationName(op))),
          ],
          topics: [],
        },
      },
    },
  ],
  path: "/",
  // The backend is running, as app-kit says at once; it is the platform that is not reached.
  api: () => ({
    call: away,
    subscribe: away,
    onBackend: (listener: (state: "running") => void) => {
      listener("running");
      return () => {};
    },
  }),
  raw: () => ({ fetch: away, socket: away }),
  navigate: () => {},
  onNavigate: () => () => {},
  setTitle: () => {},
  onState: (listener: (state: "connecting") => void) => {
    listener("connecting");
    return () => {};
  },
} as unknown as Session);

const memory = new Map<string, string>();
const fallback: Storage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key) => memory.get(key) ?? null,
  key: (index) => [...memory.keys()][index] ?? null,
  removeItem: (key) => void memory.delete(key),
  setItem: (key, value) => void memory.set(key, String(value)),
};

// A test whose stand-in throws (storage refused) sees the refusal, as the code it drives would.
keepFrameStorageInForTests(() => {
  const scope = globalThis as {
    window?: { localStorage?: Storage };
    localStorage?: Storage;
  };
  return scope.window?.localStorage ?? scope.localStorage ?? fallback;
});
