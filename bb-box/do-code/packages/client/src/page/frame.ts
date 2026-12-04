// The page's host in bb box's frame (bb-box/docs/protocol/4-frames.md): who is signed in from
// the platform's `init`, Do Code's operations by name through app-kit's
// client (the web app names them as Do Code does, `model-access.list`; the catalog, and so the
// platform, as `modelAccess.list`: `catalogOperationName`), its two topics as app-kit subscriptions (subscribe first, then read; read again on
// `gone`), and the frame's link to the platform from `onState`. Reconnecting the event
// connection and renewing the frame's token are app-kit's.
import {
  BbError,
  type CallOptions,
  type Session,
} from "@bb-box/app-kit/frontend";
import type { Api } from "@bb-box/app-kit";
import { catalogOperationName } from "@do-code/protocol";
import {
  CallError,
  GivenUp,
  NotServed,
  Unreached,
  sentenceOf,
} from "./calls.ts";
import type { PageHost } from "./host.ts";

/** The name of Do Code's API, as its backend declares it in its catalog. */
export const DO_CODE_API = "app.bb.docode";

/** What the page says of an operation the backend does not serve here yet. */
export const NOT_AVAILABLE_YET = "This is not available here yet.";

/** Machines' API, whose `computers` topic tells the person's pages of their computers. */
export const MACHINES_API = "app.bb.machines";

/** The platform's words for a call that never reached Do Code's backend. */
const NOT_REACHED = new Set([
  "UnknownOperation",
  "Unavailable",
  "BackendUnavailable",
]);

/** The status Do Code's server answered each of its refusals with, by the refusal's name. */
const APP_STATUS: Record<string, number> = {
  NotFound: 404,
  Denied: 403,
  Conflict: 409,
  Invalid: 400,
};

/**
 * For the frame tests: told each operation the page asked for and the backend does not serve,
 * which makes no request a test could see (`globalThis.__doCodeNotServed`).
 */
const notServedTap = () =>
  (globalThis as { __doCodeNotServed?: (op: string) => void })
    .__doCodeNotServed;

export function frameHost(bb: Session, api: string = DO_CODE_API): PageHost {
  const client = bb.api<Api>(api as Api["name"]);
  // What the platform said, as the frame loaded, of the operations and topics Do Code's API has
  // here. Not there at all: the backend is not installed (or not yet), and nothing is reached.
  const served = bb.workspaces.find((workspace) => workspace.id === bb.home)
    ?.apis[api];
  const failure = (op: string, error: unknown): Error => {
    if (!(error instanceof BbError))
      return new Unreached(op, "Do Code's server cannot be reached.");
    if (error.from === "platform" && NOT_REACHED.has(error.name)) {
      if (served !== undefined && error.name === "UnknownOperation") {
        // The backend is there, and does not do this (yet).
        return notYet(op);
      }
      return new Unreached(
        op,
        served === undefined
          ? "Do Code's server is not running here."
          : "Do Code's server cannot be reached.",
      );
    }
    // The backend's refusals come through the platform as 422, by name; the page tells them
    // apart by the statuses Do Code's server gave them (gone or not theirs, a conflict).
    const status =
      (error.from === "app" ? APP_STATUS[error.name] : undefined) ??
      error.status;
    return new CallError(
      op,
      status,
      sentenceOf(status, error.message),
      error.name,
    );
  };
  // Not installed here: nothing is asked of the platform, which said so in `init` (a frame
  // opened after the backend is installed sees it).
  const notThere = (op: string) =>
    new Unreached(op, "Do Code's server is not running here.");
  // An operation the backend does not serve yet is not asked for: it is refused here, without a
  // request the browser would log as failed, as not served (`NotServed`), which nothing takes
  // for a thread or a code that is not there.
  const offered = new Set(served?.operations ?? []);
  const notYet = (op: string) => new NotServed(op, NOT_AVAILABLE_YET);
  // Do Code uses Machines (its app.json): the person's computers are followed on Machines' own
  // topic, as Machines' page follows them, where the platform says Machines has it here.
  const machines = bb.workspaces.find((workspace) => workspace.id === bb.home)
    ?.apis[MACHINES_API];
  const computersHere = machines?.topics.includes("computers") === true;
  return {
    me: { id: bb.me.id, name: bb.me.name, email: bb.me.email, image: null },
    serves: (op) => offered.has(catalogOperationName(op)),
    installed: served !== undefined,
    async call(op, input, options = {}) {
      if (served === undefined) throw notThere(op);
      const named = catalogOperationName(op);
      if (!offered.has(named)) {
        notServedTap()?.(op);
        throw notYet(op);
      }
      const { signal, keepalive } = options;
      try {
        return await (
          client.call as (
            op: string,
            input: unknown,
            options: CallOptions,
          ) => Promise<unknown>
        )(named, input, {
          ...(signal === undefined ? {} : { signal }),
          ...(keepalive === undefined ? {} : { keepalive }),
        });
      } catch (error) {
        // Called off by what made it: given up, not "cannot be reached".
        if (signal?.aborted === true) throw new GivenUp(op);
        throw failure(op, error);
      }
    },
    async subscribe(topic, key, handlers) {
      if (served === undefined) throw notThere(topic);
      try {
        return await (
          client.subscribe as (
            topic: string,
            key: string,
            handler: (event: unknown) => void,
            options: {
              onGone: () => void;
              onRefused: (error: BbError) => void;
            },
          ) => Promise<() => void>
        )(topic, key, (event) => handlers.event(event), {
          onGone: () => handlers.gone(),
          onRefused: (error) => handlers.refused(failure(topic, error)),
        });
      } catch (error) {
        throw failure(topic, error);
      }
    },
    ...(computersHere
      ? {
          followComputers: (handlers: {
            changed(machine: string): void;
            gone(): void;
          }) =>
            (
              bb.api<Api>(MACHINES_API as Api["name"]).subscribe as (
                topic: string,
                key: string,
                handler: (event: unknown) => void,
                options: { onGone: () => void },
              ) => Promise<() => void>
            )(
              "computers",
              bb.me.id,
              (event) => {
                const machine = (event as { machine?: unknown }).machine;
                if (typeof machine === "string") handlers.changed(machine);
              },
              { onGone: () => handlers.gone() },
            ),
        }
      : {}),
    onBackend: (listener) => client.onBackend(listener),
    onState: (listener) => bb.onState(listener),
  };
}
