// The secret card's answer (the page's `answerSecret`, requestAnswers.ts) as the one call it
// makes on the backend: `secrets.answer` with the values and the keep choice. Nothing else
// carries a value.
import type { PendingRequest } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { createPersonHubs } from "../../src/page/hub.ts";
import { emptyState, fromGateway, summaryOf, THREAD } from "./harness.ts";

const VALUE = "sk-live-8b1e55d0-typed-by-a-person";
const OTHER = "pw-41c9-second-value";
const pending = (names: string[]): PendingRequest => ({
  id: "sec_1",
  plugin: "secrets",
  kind: "secret",
  title: `The agent asks for ${names.join(", ")}`,
  data: {
    fields: names.map((name) => ({ name, description: null })),
    file: "/work/.env",
    machine: "sandbox",
    purpose: null,
    keep: true,
  },
  actions: [{ id: "decline", label: "Don't give it" }],
  answer: "secrets.answer",
  createdAt: 1,
});

/** A gateway with one thread that has asked for secrets, which keeps every request it was sent. */
function gateway(names: string[], refuse?: { status: number; error: string }) {
  const sent: { path: string; op: string; body: string }[] = [];
  let requests = [pending(names)];
  // What a stream of the thread says: a snapshot from before the request was raised, and no more.
  const behind = new TextEncoder().encode(
    `data: ${JSON.stringify({ type: "snapshot", state: emptyState() })}\n\n`,
  );
  const gateway = {
    user: { id: "user_1" },
    call: async (path: string, init?: RequestInit) => {
      const op = decodeURIComponent(path.split("/").at(-1)!);
      const body = String(init?.body ?? "{}");
      if (op === "events")
        return new Response(
          new ReadableStream({
            start: (controller) => controller.enqueue(behind),
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      sent.push({ path, op, body });
      if (op === "threads.list")
        return Response.json({
          threads:
            JSON.parse(body).archived === true
              ? []
              : [summaryOf({ id: THREAD })],
        });
      if (op === "threads.get") return Response.json(summaryOf({ id: THREAD }));
      if (op === "threads.state")
        return Response.json({ ...emptyState(), requests });
      if (op === "secrets.answer") {
        if (refuse !== undefined)
          return Response.json(
            { error: refuse.error },
            { status: refuse.status },
          );
        requests = [];
      }
      return Response.json({ ok: true });
    },
  };
  const { viewer, threadEvents } = fromGateway(gateway);
  const backend = createPersonHubs({
    pollMs: 60_000,
    lingerMs: 0,
    threadEvents,
  });
  const commands = backend.commands(viewer);
  const follow = (listener: (status: string) => void) =>
    backend.views(viewer).follow(THREAD, (thread) => listener(thread.status));
  const run = async (input: unknown): Promise<Outcome> => {
    try {
      await commands.answerSecret(input as never);
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const answers = () => sent.filter((one) => one.op === "secrets.answer");
  return { run, sent, answers, follow };
}
/** How an answer ended: done, or refused with what it threw. */
type Outcome = { ok: true } | { ok: false; error: unknown };

const save = (values: Record<string, string>, keep?: boolean) => ({
  threadId: THREAD,
  turnItemId: "request:sec_1",
  answer: { type: "save", values, ...(keep === undefined ? {} : { keep }) },
});

describe("the secret card's answer", () => {
  it("reaches secrets.answer with the values and the keep choice, and no other call or URL has a value", async () => {
    const { run, sent, answers } = gateway(["API_KEY", "DB_PASSWORD"]);
    const exit = await run(save({ API_KEY: VALUE, DB_PASSWORD: OTHER }, false));
    expect(exit.ok).toBe(true);
    expect(
      answers().map((one) => ({ path: one.path, input: JSON.parse(one.body) })),
    ).toEqual([
      {
        path: "/api/v1/ops/secrets.answer",
        input: {
          threadId: THREAD,
          requestId: "sec_1",
          values: { API_KEY: VALUE, DB_PASSWORD: OTHER },
          keep: false,
        },
      },
    ]);
    for (const one of sent) {
      expect(one.path).not.toContain(VALUE);
      expect(one.path).not.toContain(OTHER);
      if (one.op !== "secrets.answer")
        expect(
          one.body.includes(VALUE) || one.body.includes(OTHER),
          one.op,
        ).toBe(false);
    }
    // What it answers with has no value either.
    expect(JSON.stringify(exit)).not.toContain(VALUE);
  });

  it("leaves keep unsaid when the card did not offer it, and declines with no values", async () => {
    const kept = gateway(["API_KEY"]);
    await kept.run(save({ API_KEY: VALUE }));
    expect(JSON.parse(kept.answers()[0]!.body)).toEqual({
      threadId: THREAD,
      requestId: "sec_1",
      values: { API_KEY: VALUE },
    });
    const declined = gateway(["API_KEY"]);
    const exit = await declined.run({
      threadId: THREAD,
      turnItemId: "request:sec_1",
      answer: { type: "decline" },
    });
    expect(exit.ok).toBe(true);
    expect(declined.answers().map((one) => JSON.parse(one.body))).toEqual([
      { threadId: THREAD, requestId: "sec_1", action: "decline" },
    ]);
  });

  it("fails with a sentence for the card that never repeats what was typed", async () => {
    const said = (exit: Outcome) =>
      JSON.stringify(exit) +
      (exit.ok
        ? ""
        : String((exit.error as { message?: string } | undefined)?.message));
    const refused = gateway(["API_KEY"], {
      status: 400,
      error:
        "API_KEY is already in /work/.env in a form that cannot be changed.",
    });
    const exit = await refused.run(save({ API_KEY: VALUE }));
    expect(exit.ok).toBe(false);
    expect(said(exit)).toContain("API_KEY is already in /work/.env");
    expect(said(exit)).not.toContain(VALUE);
    // A gateway that echoed the value back is not quoted.
    const echoed = await gateway(["API_KEY"], {
      status: 400,
      error: `Bad value ${VALUE}`,
    }).run(save({ API_KEY: VALUE }));
    expect(said(echoed)).toContain("Could not store the secret.");
    expect(said(echoed)).not.toContain(VALUE);
    const gone = await gateway(["API_KEY"], {
      status: 409,
      error: "That request is no longer open.",
    }).run(save({ API_KEY: VALUE }));
    expect(said(gone)).toContain("already answered");
    // A request that is not there makes no call at all.
    const absent = gateway(["API_KEY"]);
    const none = await absent.run({
      ...save({ API_KEY: VALUE }),
      turnItemId: "request:sec_other",
    });
    expect(said(none)).toContain("no longer exists");
    expect(absent.answers()).toEqual([]);
    expect(said(none)).not.toContain(VALUE);
  });

  it("asks the thread itself before refusing a request that its subscription has not heard of", async () => {
    const { follow, run, answers } = gateway(["API_KEY"]);
    let status = "";
    const stop = follow((now) => void (status = now));
    try {
      // The page has the thread's snapshot: what it holds of the thread has no request.
      await expect.poll(() => status).toBe("live");
      const exit = await run(save({ API_KEY: VALUE }));
      expect(exit.ok).toBe(true);
      expect(answers().map((one) => JSON.parse(one.body))).toEqual([
        { threadId: THREAD, requestId: "sec_1", values: { API_KEY: VALUE } },
      ]);
    } finally {
      stop();
    }
  });
});
