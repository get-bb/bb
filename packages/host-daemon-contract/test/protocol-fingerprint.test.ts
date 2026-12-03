import { describe, expect, it } from "vitest";
import { HOST_DAEMON_PROTOCOL_VERSION } from "../src/protocol.js";
import {
  readRecordedFingerprint,
  wireFingerprint,
} from "./wire-fingerprint.js";

const RECORD = "pnpm --filter @bb/host-daemon-contract run protocol:record";

describe("host daemon protocol version", () => {
  it("changes whenever the server/daemon wire surface changes", () => {
    const recorded = readRecordedFingerprint();
    const live = wireFingerprint();
    if (live === recorded.sha256) {
      expect(
        HOST_DAEMON_PROTOCOL_VERSION,
        `HOST_DAEMON_PROTOCOL_VERSION changed without a wire change; record it with: ${RECORD}`,
      ).toBe(recorded.protocolVersion);
      return;
    }
    const message =
      HOST_DAEMON_PROTOCOL_VERSION > recorded.protocolVersion
        ? `Wire surface changed and the protocol version was bumped. Record it with: ${RECORD}`
        : "Server/daemon wire schemas or limits changed but HOST_DAEMON_PROTOCOL_VERSION did not. " +
          "Enrolled machines update only when the version changes, so bump it in src/protocol.ts and run " +
          `${RECORD}. If the previously shipped daemon stays compatible and a test proves it, run ` +
          `${RECORD} -- --compatible "<why, and the test that proves it>" instead.`;
    expect(live, message).toBe(recorded.sha256);
  });
});
