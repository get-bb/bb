import { appendFileSync } from "node:fs";
import { stable, journal, machine, release } from "./inputs.js";
import { text, reads } from "./wire.mjs";

function record(event) {
  appendFileSync(journal, release + " " + event + "\n");
}

export async function register(bb, refresh) {
  const { activate } = await import(stable);
  activate(bb, record);
  record("start");
  const fields = bb.settings.define({
    label: { type: "string", label: "Label", default: "Before" },
  });
  const host = bb.hosts.experimental_client({
    contract: { echo: { input: text, output: text } },
  });
  const current = async () => {
    const { label } = await fields.get();
    return label + ": " + ((await bb.storage.kv.get("message")) ?? "empty");
  };
  bb.cli.register({
    name: "archive",
    summary: "Read the compatibility fixture",
    commands: [
      {
        name: "show",
        summary: "Read the stored message",
        usage: "bb archive show",
      },
    ],
    async run() {
      return { exitCode: 0, stdout: await current() };
    },
  });
  bb.rpc.register(reads, {
    current,
    async lookup(id) {
      return (await bb.sdk.hosts.get({ hostId: id })).name;
    },
    async save(message) {
      const value = await host.call("echo", message, { hostId: machine });
      await bb.storage.kv.set("message", value);
      record("write " + value);
      bb.rpc.experimental_invalidateAll();
      refresh?.();
      return current();
    },
  });
  bb.rpc.experimental_whileWatched("current", (_read, signal) => {
    record("watch");
    signal.addEventListener("abort", () => record("unwatch"), { once: true });
  });
  return current;
}

export default async function entry(bb) {
  await register(bb);
}
