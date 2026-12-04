/**
 * A backend that asks the platform for tokens that act as its caller (POST /bb/token) and ends
 * them by label (POST /bb/token/revoke), as Do Code does for a thread; and says who it was told is
 * calling (tokens.test.ts). The everywhere fixture runs this same file from its own folder: the
 * catalog is the api.json of the folder the backend runs in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AppError,
  apiOf,
  appToken,
  serve,
  type ServeOptions,
} from "@bb-box/app-kit";

const api = apiOf(
  JSON.parse(readFileSync(join(process.cwd(), "api.json"), "utf8")),
);

/** A call to the platform's routes for backends, on the address backends are given. */
const platform = async (path: string, body: unknown) => {
  const response = await fetch(`${process.env["BB_PLATFORM_URL"]}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${appToken()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (response.status !== 200)
    throw new AppError("Refused", JSON.stringify(answer));
  return answer;
};

const options: ServeOptions = {
  raw: {
    "/echo": {
      http: (_request, response, caller) => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(`${caller.via} ${caller.id} ${caller.app}`);
      },
    },
    "/hidden": {
      http: (_request, response) => {
        response.writeHead(200).end("hidden");
      },
    },
  },
};

serve(
  api,
  {
    // The label as given (anything, so that the platform's refusal of a bad one is seen), for
    // the caller or another member named.
    token: (
      { label, member }: { label?: unknown; member?: string },
      caller: { id: string },
    ) => platform("/bb/token", { member: member ?? caller.id, label }),
    revoke: ({ label }: { label: string }) =>
      platform("/bb/token/revoke", { label }),
    whoami: (
      _input: unknown,
      caller: {
        id: string;
        name: string;
        role: string;
        via: string;
        app: string;
      },
    ) => ({
      id: caller.id,
      name: caller.name,
      role: caller.role,
      via: caller.via,
      app: caller.app,
    }),
  } as never,
  options,
);
