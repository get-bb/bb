/**
 * A backend that asks the platform for tokens that act as its caller (POST /bb/token) and ends
 * them by label (POST /bb/token/revoke), as Do Code does for a thread; and says who it was told is
 * calling (tokens.test.ts), and what it may use (apis.test.ts). The everywhere fixture runs this same file from its own folder: the
 * catalog is the api.json of the folder the backend runs in.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AppError,
  apiOf,
  appToken,
  BbError,
  call,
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
    // The backend's own call, for the caller, with app-kit's `call`: what it reaches.
    relay: async (
      input: { api: string; operation: string; input?: object },
      caller: { id: string },
    ) => {
      try {
        const body = await call(
          { name: input.api, permissions: {}, operations: {} } as never,
          input.operation as never,
          (input.input ?? {}) as never,
          { member: caller.id },
        );
        return { status: 200, body };
      } catch (error) {
        if (!(error instanceof BbError)) throw error;
        return {
          status: error.status,
          body: { error: { name: error.name, message: error.message } },
        };
      }
    },
    reset: () => ({ reset: true }),
    // What the platform answers this backend at GET /api/w/<ws>/apis, as itself or for the caller.
    apis: async (
      { asMember }: { asMember?: boolean },
      caller: { id: string },
    ) => {
      const response = await fetch(
        `${process.env["BB_PLATFORM_URL"]}/api/w/${process.env["BB_WORKSPACE"]}/apis`,
        {
          headers: {
            authorization: `Bearer ${appToken()}`,
            ...(asMember === true ? { "bb-member": caller.id } : {}),
          },
        },
      );
      return { status: response.status, body: await response.json() };
    },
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
