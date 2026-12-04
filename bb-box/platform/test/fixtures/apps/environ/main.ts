/**
 * A backend for the tests of the environment a backend is given (docs/protocol/2-calls.md, hop
 * 2). At start it writes its own environment, the app token and secret app-kit took, and the
 * environment a process it starts inherits, to its data directory.
 */
import { appSecret, appToken, defineApi, serve } from "@bb-box/app-kit";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env["BB_DATA_DIR"]!;
const child = execFileSync(
  process.execPath,
  ["-e", "process.stdout.write(JSON.stringify(process.env))"],
  { encoding: "utf8" },
);
writeFileSync(
  join(dir, "seen.json"),
  JSON.stringify({
    own: process.env,
    token: appToken(),
    secret: appSecret(),
    child: JSON.parse(child),
  }),
);

serve(
  defineApi({ name: "test.bb.environ", permissions: {}, operations: {} }),
  {},
);
