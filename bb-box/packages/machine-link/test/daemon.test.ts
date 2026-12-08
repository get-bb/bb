import { describe, expect, test } from "vitest";
import { decodeDaemonFrame } from "../src/wire/daemon.ts";

describe("decodeDaemonFrame", () => {
  test("takes a frame of the protocol, field by field", () => {
    const hello = {
      t: "hello",
      platform: "linux",
      hostname: "box",
      home: "/home/ada",
      readOnly: false,
      version: "1.2.3",
      jobs: true,
    };
    expect(decodeDaemonFrame(JSON.stringify(hello))).toEqual(hello);
    const end = {
      t: "job_end",
      scope: "s",
      job: "j",
      value: { state: "exited", exitCode: 0 },
    };
    expect(decodeDaemonFrame(JSON.stringify(end))).toEqual(end);
    const result = {
      t: "exec_result",
      id: "r1",
      stdout: "hi\n",
      stderr: "",
      exitCode: 0,
    };
    expect(decodeDaemonFrame(JSON.stringify(result))).toEqual(result);
  });

  test("drops what does not fit: no frame, an unknown kind, or a field of the wrong type", () => {
    for (const raw of [
      "not json",
      "{}",
      "[]",
      JSON.stringify({ t: "nothing" }),
      JSON.stringify({ t: "__proto__" }),
      JSON.stringify({ t: "job_end" }),
      JSON.stringify({ t: "job_end", scope: { a: 1 }, job: ["x"], value: {} }),
      JSON.stringify({ t: "job_end", scope: "s", job: "j", value: null }),
      JSON.stringify({ t: "hello", home: { a: 1 }, platform: 5 }),
      JSON.stringify({ t: "exec_result", id: "nope", stdout: 1 }),
      JSON.stringify({ t: "err", id: {}, code: "x", message: null }),
      JSON.stringify({ t: "err", id: "e", code: "made_up", message: "no" }),
      JSON.stringify({
        t: "file_chunk",
        id: "f",
        seq: -1,
        data: "",
        last: true,
      }),
      JSON.stringify({ t: "ws_open", id: "zzz" }),
    ]) {
      expect(decodeDaemonFrame(raw), raw).toBeNull();
    }
  });
});
