import { createMigratedConnection } from "@bb/db/testing";
import { describe, expect, it, vi } from "vitest";
import {
  emitThreadWrite,
  listenToThreadWrites,
} from "../../../src/services/plugins/plugin-thread-writes.js";

const rewound = { threadId: "thr_1", from: 3, to: 9 };
const setup = () => {
  const db = createMigratedConnection();
  db.run("CREATE TABLE notes (body TEXT NOT NULL)");
  const note = (body: string) => db.run(`INSERT INTO notes VALUES ('${body}')`);
  const notes = () =>
    db.all<{ body: string }>("SELECT body FROM notes").map(({ body }) => body);
  const errors: unknown[] = [];
  const listen = (listener: (payload: unknown) => unknown, event = "rewound") =>
    listenToThreadWrites(db, {
      event,
      listener,
      onError: (error) => void errors.push(error),
    });
  const emit = () =>
    db.transaction((tx) => emitThreadWrite(tx, "rewound", () => rewound));
  return { db, note, notes, errors, listen, emit };
};

describe("events while bb saves a thread", () => {
  it("saves what a listener writes with the change, or not at all", () => {
    const { db, note, notes, listen } = setup();
    const heard = vi.fn(() => note("a"));
    listen(heard);
    expect(() =>
      db.transaction((tx) => {
        emitThreadWrite(tx, "rewound", () => rewound);
        expect(notes()).toEqual(["a"]);
        throw new Error("the change failed");
      }),
    ).toThrow("the change failed");
    expect(heard).toHaveBeenCalledWith(rewound);
    expect(notes()).toEqual([]);
  });

  it("undoes only the listener that throws, and saves the change", () => {
    const { db, note, notes, errors, listen } = setup();
    listen(() => {
      note("half");
      throw new Error("broken");
    });
    listen(() => note("whole"));
    db.transaction((tx) => {
      note("change");
      emitThreadWrite(tx, "rewound", () => rewound);
    });
    expect(notes()).toEqual(["change", "whole"]);
    expect(errors).toEqual([new Error("broken")]);
  });

  it("refuses a listener that waits, because its writes would come too late", async () => {
    const { note, notes, errors, listen, emit } = setup();
    listen(async () => {
      note("early");
      await Promise.reject(new Error("late"));
    });
    emit();
    expect(notes()).toEqual([]);
    expect(String(errors[0])).toContain("has to be synchronous");
  });

  it("reads the payload only for a listener, and stops when asked", () => {
    const { db, listen, emit } = setup();
    const read = vi.fn(() => rewound);
    const other = vi.fn();
    listen(other, "messageSent");
    db.transaction((tx) => emitThreadWrite(tx, "rewound", read));
    expect(read).not.toHaveBeenCalled();
    const heard = vi.fn();
    const stop = listen(heard);
    emit();
    stop();
    emit();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    const second = setup();
    second.emit();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
