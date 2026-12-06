import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { afterEach, describe, expect, it } from "vitest";

interface Seen {
  events: string[];
  output: string[];
  ok: boolean;
}

async function run(sandbox: CodemodeSandbox, code: string): Promise<Seen> {
  const events: string[] = [];
  let answered = 0;
  const started = sandbox.start(code, {
    startedAt: 1_000,
    seed: 7,
    globals: [{ name: "step" }],
    onCall: (call) => {
      events.push(`call ${call.name}`);
      answered += 1;
      started.deliver(answered, 1_000 + answered, call.id, {
        ok: true,
        value: answered,
      });
    },
    onOutput: (item) => {
      events.push(item.type === "text" ? `output ${item.text}` : "image");
    },
    onSignal: (name, data) => {
      events.push(name === "notify" ? `notify ${data}` : "yield");
    },
  });
  const result = await started.result;
  return {
    events,
    output: result.output.map((item) =>
      item.type === "text" ? item.text : "image",
    ),
    ok: result.ok,
  };
}

describe("the patched sandbox", () => {
  const sandboxes: CodemodeSandbox[] = [];

  afterEach(async () => {
    await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.close()));
  });

  function sandbox(): CodemodeSandbox {
    const made = new CodemodeSandbox();
    sandboxes.push(made);
    return made;
  }

  const SCRIPT = `text("one");
await notify({ failed: 1 });
await step();
console.log("two");
await yieldControl();
await notify("late");
text("three");`;

  it("hands the host each output item and each notify() and yieldControl() as the script makes them, in order with its calls, and keeps the signals out of the result", async () => {
    const seen = await run(sandbox(), SCRIPT);
    expect(seen.ok).toBe(true);
    expect(seen.events).toEqual([
      "output one",
      'notify {"failed":1}',
      "call step",
      "output two",
      "yield",
      "notify late",
      "output three",
    ]);
    expect(seen.output).toEqual(["one", "two", "three"]);
  });

  it("makes the same events again when the script is run again with the same answers, so a host can count what it already has", async () => {
    const first = await run(sandbox(), SCRIPT);
    const second = await run(sandbox(), SCRIPT);
    expect(second.events).toEqual(first.events);
  });

  it("does not let a script replace the helpers, and a sandbox global may not take their names", async () => {
    const seen = await run(
      sandbox(),
      `try { notify = () => 1; } catch {}\nawait notify("still");`,
    );
    expect(seen.events).toEqual(["notify still"]);
    expect(() =>
      sandbox().start("return 1", {
        startedAt: 0,
        seed: 0,
        globals: [{ name: "yieldControl" }],
        onCall: () => undefined,
      }),
    ).toThrow('Invalid global name "yieldControl"');
  });
});
