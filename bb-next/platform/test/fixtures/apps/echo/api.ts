/** The echo fixture's API: raw routes for the tests of docs/protocol/3-live.md. */
import { defineApi } from "@bb-next/app-kit";

export const echoApi = defineApi({
  name: "test.bb.echo",
  permissions: { read: { title: "Use the echo", grantedTo: "member" } },
  operations: {},
  raw: {
    // /echo/request answers what it received; /echo/hop answers with headers its Connection
    // header names; /echo/after-refusal counts bytes that reached /odd/keep; a WebSocket that
    // echoes.
    "/echo": { permission: "read", visibility: "private" },
    // WebSocket handshakes answered by hand: /odd/cookie, /odd/refuse, /odd/protocol, /odd/keep.
    "/odd": { permission: "read", visibility: "private" },
    // Declared, with no handlers: the backend answers 404 to anything.
    "/none": { permission: "read", visibility: "private" },
  },
});
