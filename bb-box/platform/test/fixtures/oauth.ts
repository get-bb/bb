// Not in the package. The platform's own entry point, with MCP clients' documents stood in for:
// a client whose id is https://<host><path> has its document fetched from
// BB_BOX_TEST_CLIENT_METADATA/<host><path> instead, over plain http on this machine
// (src/client-metadata.ts), so that a test can publish one without a public https address.
import { boot } from "../../src/boot.ts";
import { readSettings } from "../../src/settings.ts";

const standIn = process.env["BB_BOX_TEST_CLIENT_METADATA"];
if (!standIn) throw new Error("BB_BOX_TEST_CLIENT_METADATA names no stand-in.");
await boot({
  ...readSettings(process.argv.slice(2), process.env),
  clientMetadataStandIn: standIn,
});
