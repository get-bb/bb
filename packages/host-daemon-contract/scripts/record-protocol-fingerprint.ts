import { HOST_DAEMON_PROTOCOL_VERSION } from "../src/protocol.js";
import {
  readRecordedFingerprint,
  wireFingerprint,
  writeRecordedFingerprint,
} from "../test/wire-fingerprint.js";

const args = process.argv.slice(2);
const compatibleIndex = args.indexOf("--compatible");
const reason = compatibleIndex >= 0 ? args[compatibleIndex + 1] : undefined;
const recorded = readRecordedFingerprint();
const sha256 = wireFingerprint();

if (sha256 === recorded.sha256) {
  writeRecordedFingerprint({
    ...recorded,
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
  });
  console.log("Wire surface unchanged.");
} else if (HOST_DAEMON_PROTOCOL_VERSION > recorded.protocolVersion) {
  writeRecordedFingerprint({
    protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
    sha256,
    compatibleChanges: [],
  });
  console.log(
    `Recorded wire surface for protocol ${HOST_DAEMON_PROTOCOL_VERSION}.`,
  );
} else if (reason !== undefined && reason.trim() !== "") {
  writeRecordedFingerprint({
    protocolVersion: recorded.protocolVersion,
    sha256,
    compatibleChanges: [...recorded.compatibleChanges, { sha256, reason }],
  });
  console.log("Recorded a compatible wire change.");
} else {
  console.error(
    `The server/daemon wire surface changed but HOST_DAEMON_PROTOCOL_VERSION is still ${HOST_DAEMON_PROTOCOL_VERSION}. ` +
      'Bump it in src/protocol.ts and rerun, or, if the previously shipped daemon stays compatible and a test proves it, rerun with --compatible "<why, and the test that proves it>".',
  );
  process.exitCode = 1;
}
