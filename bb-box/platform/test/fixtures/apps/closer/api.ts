/** The closer fixture's API: one raw route, for the tests of the platform's connections to it. */
import { defineApi } from "@bb-box/app-kit";

export const closerApi = defineApi({
  name: "test.bb.closer",
  permissions: { use: { title: "Use the closer", grantedTo: "member" } },
  operations: {},
  raw: { "/r": { permission: "use", visibility: "private" } },
});
