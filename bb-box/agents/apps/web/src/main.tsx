import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { holdBootCurtain } from "./bootCurtain";
import { connectFrame } from "./frame";
import { frameHistory, loadFirstPlace } from "./frameHistory";
import { keepWhatThePageKeeps } from "./kept";

// agents: the shell says who is signed in and where the app starts (its `init`) before anything
// of the app is made; the router's place is kept with the shell's (frameHistory). Then what the
// person's pages keep is read from the backend, before the app's stores are made and read it:
// the app is loaded only after that.
const session = await connectFrame();
await keepWhatThePageKeeps();
const [{ getRouter }, { AppRoot }] = await Promise.all([
  import("./router"),
  import("./AppRoot"),
]);
const router = getRouter(frameHistory(session));

// agents: a split chunk that fails to load (the hashed assets went stale under a new build) is
// not answered with a reload: in a frame nothing survives one to say it was tried already, so
// a lasting failure would reload for ever. It surfaces through the route's error boundary,
// whose Reload is the person's to press.
export const startup = loadFirstPlace(router).then(() => {
  holdBootCurtain();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <AppRoot router={router} />
    </React.StrictMode>,
  );
});
