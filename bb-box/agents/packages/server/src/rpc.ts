import {
  type CallContext,
  type Caller,
  errorFromResponse,
  errorResponse,
  type Op,
  OpError,
} from "@bb-box/agents-plugin";
import type { ActorStub } from "@bb-box/agents-runtime";
import { CALLER_HEADER, encodeCaller, readCaller } from "./caller.ts";
import type { RealmHost } from "./realm.ts";

/**
 * How places reach each other. Actors have no RPC of their own: a call is a `fetch` on a stub,
 * carrying the operation's name, its input, and who is asking, which only a gateway or another
 * actor of the deployment can write.
 */

const JSON_HEADERS = { "content-type": "application/json" };

/** Call an operation that runs in another actor. */
export async function callActor(
  stub: ActorStub,
  op: Op,
  input: unknown,
  { caller, signal }: CallContext,
): Promise<unknown> {
  const response = await stub.fetch(
    new Request(`http://actor/ops/${encodeURIComponent(op.name)}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, [CALLER_HEADER]: encodeCaller(caller) },
      body: JSON.stringify({ input: input ?? {} }),
      signal,
    }),
  );
  if (!response.ok) throw await errorFromResponse(response);
  const { result } = (await response.json()) as { result: unknown };
  return result;
}

/** Answer a call that arrived from the gateway or another actor, for the actor it reached. */
export async function serveOp(
  realm: RealmHost,
  request: Request,
  name: string,
): Promise<Response> {
  try {
    const caller = readCaller(request);
    if (caller === undefined)
      throw new OpError("forbidden", "The call names no caller");
    const op = realm.kernel.op(name);
    if (op === null)
      throw new OpError("unimplemented", `There is no operation ${name} here`);
    const { input } = (await request.json()) as { input?: unknown };
    const result = await realm.call(caller, op, input as never, request.signal);
    return Response.json({ result: result ?? null });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Post a note to another actor. A courtesy: it never fails what caused it. */
export function tell(
  stub: ActorStub,
  path: string,
  body: unknown,
  onError?: (error: unknown) => void,
): Promise<void> {
  return stub
    .fetch(
      new Request(`http://actor${path}`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(body ?? {}),
      }),
    )
    .then(
      async (response) => {
        // Drain the body, which a runtime may otherwise hold open.
        await response.arrayBuffer().catch(() => undefined);
        if (!response.ok)
          onError?.(new Error(`${path} answered ${response.status}`));
      },
      (error: unknown) => onError?.(error),
    );
}

/** The caller of a plugin's own work, with nobody behind it. */
export const pluginCaller = (thread: string | null): Caller => ({
  user: null,
  role: "member",
  door: "system",
  thread,
  person: false,
  via: [],
});

/** The operation a thread is told by a machine's link that a command it watched ended. */
export const JOBS_ENDED_OP = "commands.ended";

/**
 * Tell a thread that commands it left running on a machine ended, so that it looks at them now
 * rather than at its next look. Called by a machine's link when its daemon says so. A short
 * request: the thread looks, sends word and answers.
 */
export async function tellJobsEnded(
  threads: { get(name: string): ActorStub },
  threadId: string,
  jobs: readonly string[],
): Promise<void> {
  const response = await threads.get(threadId).fetch(
    new Request(`http://actor/ops/${encodeURIComponent(JOBS_ENDED_OP)}`, {
      method: "POST",
      headers: {
        ...JSON_HEADERS,
        [CALLER_HEADER]: encodeCaller(pluginCaller(threadId)),
      },
      body: JSON.stringify({ input: { threadId, jobs } }),
    }),
  );
  await response.arrayBuffer().catch(() => undefined);
  if (!response.ok)
    throw new Error(`${JOBS_ENDED_OP} answered ${response.status}`);
}
