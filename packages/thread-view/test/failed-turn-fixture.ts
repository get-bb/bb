import { createTimelineEventFactory } from "./timeline-test-harness.js";

export function failedTurnEvents(threadId: string) {
  const event = createTimelineEventFactory({ threadId });
  const reply = "The report contains three entries.";
  const work = [
    event.turnStarted(),
    event.commandCompleted({ itemId: "tool", command: "wc -l report.txt" }),
    event.assistantDelta({ itemId: "answer", delta: reply }),
    event.assistantCompleted({ itemId: "answer", text: reply }),
  ];
  const steer = event.clientTurnRequested({
    initiator: "system",
    target: { kind: "auto", expectedTurnId: "turn-1" },
    text: "Continue after reconnect.",
  });
  return [
    ...work,
    steer,
    event.inputAccepted({ clientRequestId: steer.data.requestId }),
    event.providerError({ message: "Provider unavailable", willRetry: false }),
    event.turnCompleted({ status: "failed" }),
  ];
}
