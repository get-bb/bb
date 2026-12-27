import {
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";
import {
  describeSeedRuns,
  seedRange,
} from "./timeline-read-equivalence-runner.js";

const keepsRows = { keepsRows: true };

describeSeedRuns([
  ...seedRange(601, 6, { ...MIXED_EVENT_LOG, agentCallWeight: 1 }, keepsRows),
  ...seedRange(
    611,
    6,
    { ...INTERLEAVED_EVENT_LOG, agentCallWeight: 1, largeOutputChance: 0.2 },
    keepsRows,
  ),
]);
