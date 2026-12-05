// Not in the package. The platform's own entry point, with GitHub stood in for: each request the
// platform makes to github.com or api.github.com (the code's exchange, the user and their emails)
// goes to the stand-in at BB_BOX_TEST_GITHUB instead (test/github.ts), under the same path.
import { boot } from "../../src/boot.ts";
import { readSettings } from "../../src/settings.ts";

const standIn = process.env["BB_BOX_TEST_GITHUB"];
if (!standIn) throw new Error("BB_BOX_TEST_GITHUB names no stand-in.");
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "github.com" && url.hostname !== "api.github.com")
    return real(input, init);
  const to = `${standIn}/${url.hostname}${url.pathname}${url.search}`;
  return real(input instanceof Request ? new Request(to, input) : to, init);
};
await boot(readSettings(process.argv.slice(2), process.env));
