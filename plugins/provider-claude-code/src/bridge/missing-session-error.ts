export class MissingClaudeSessionError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(
      `Claude Code no longer has this thread's session ${sessionId}. It deletes sessions that were not used for cleanupPeriodDays (30 days by default).`,
      { cause },
    );
    this.name = "MissingClaudeSessionError";
  }
}

export function isMissingClaudeSessionMessage(
  message: string,
  sessionId: string,
): boolean {
  return message.includes(
    `No conversation found with session ID: ${sessionId}`,
  );
}
