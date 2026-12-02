/** Hello's backend: who is calling, and one greeting kept in the app's data directory. */
import { AppError, serve } from "@bb-next/app-kit";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { helloApi } from "./api.ts";

const file = join(process.env["BB_DATA_DIR"] ?? ".", "greeting.json");
const read = (): string => {
  try {
    return JSON.parse(readFileSync(file, "utf8")).greeting;
  } catch {
    return "Hello";
  }
};

/** Every call this backend has received, so a test can see that one never arrived. */
const calls = { whoami: 0, greeting: 0, greet: 0, "internal.stats": 0 };

serve(helloApi, {
  whoami: (_, caller) => {
    calls.whoami++;
    return { name: caller.name, role: caller.role };
  },
  greeting: () => {
    calls.greeting++;
    return { greeting: read() };
  },
  greet: ({ greeting }) => {
    calls.greet++;
    if (greeting.toLowerCase().includes("shut up")) {
      throw new AppError("TooRude", "That greeting is too rude.");
    }
    writeFileSync(file, JSON.stringify({ greeting }));
    return { greeting };
  },
  "internal.stats": () => {
    calls["internal.stats"]++;
    return { pid: process.pid, calls };
  },
});
