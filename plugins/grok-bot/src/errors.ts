export class GrokBotError extends Error {}
export const reason = (error: unknown) =>
  error instanceof GrokBotError
    ? error.message
    : "Could not reach Grok Bot. Check your connection and sign-in.";
