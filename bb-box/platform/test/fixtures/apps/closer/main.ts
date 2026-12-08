/**
 * A backend that closes a connection after it has answered on it, as one refusing an upload
 * does (it answers, then ends the connection, so the rest is not sent): `/close-later` answers
 * whole, with nothing that says the connection ends, and closes it 100 ms later. `/slow`
 * answers after 300 ms. Both on the raw route `/r` and the open route `/o`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { serve } from "@bb-box/app-kit";
import { closerApi } from "./api.ts";

const handle = (
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
) => {
  request.resume();
  const answer = () => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ path }));
  };
  if (path === "/close-later") {
    answer();
    setTimeout(() => request.socket.destroy(), 100);
  } else if (path === "/slow") setTimeout(answer, 300);
  else answer();
};

serve(
  closerApi,
  {},
  {
    raw: {
      "/r": {
        http: (request, response, _caller, path) =>
          handle(request, response, path),
      },
    },
    open: {
      "/o": {
        http: (request, response, _caller, path) =>
          handle(request, response, path),
      },
    },
  },
);
