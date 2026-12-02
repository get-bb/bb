import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { getRouter } from "./router";
import { AppRoot } from "./AppRoot";
import { connectFrame } from "./frame";
import { frameHistory } from "./frameHistory";

// do-code: the shell says who is signed in, the workspace and where the app starts (its `init`)
// before anything of the app is made; the router's place is kept with the shell's (frameHistory).
const router = getRouter(frameHistory(await connectFrame()));

// do-code: a split chunk that fails to load (the hashed assets went stale under a new build) is
// not answered with a reload: in a frame nothing survives one to say it was tried already, so
// a lasting failure would reload for ever. It surfaces through the route's error boundary,
// whose Reload is the person's to press.
export const startup = router
  .load()
  .then(() => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <AppRoot router={router} />
      </React.StrictMode>,
    );
  })
  ;
