const GESTURE_COMMIT_FEEDBACK_KEY = Symbol.for("bb.gesture-commit-feedback.v1");

export function setGestureCommitFeedback(
  ownerDocument: Document,
  feedback: (() => void) | null,
): void {
  if (feedback === null) {
    Reflect.deleteProperty(ownerDocument, GESTURE_COMMIT_FEEDBACK_KEY);
    return;
  }
  Reflect.set(ownerDocument, GESTURE_COMMIT_FEEDBACK_KEY, feedback);
}

export function playGestureCommitFeedback(ownerDocument: Document): void {
  const feedback: unknown = Reflect.get(
    ownerDocument,
    GESTURE_COMMIT_FEEDBACK_KEY,
  );
  if (typeof feedback === "function") feedback();
}
