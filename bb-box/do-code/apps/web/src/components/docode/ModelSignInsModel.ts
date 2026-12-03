/**
 * Do Code's own: what the model sign-in dialogs decide without drawing anything.
 */

/**
 * What is sent for what was typed: the text without the space around it, and nothing at all
 * only where the server says the prompt takes an empty answer (`step.prompt.allowEmpty`).
 * `null`: not an answer yet.
 */
export function signInAnswer(
  prompt: { readonly allowEmpty?: boolean } | null,
  typed: string,
): string | null {
  const answer = typed.trim();
  if (answer.length > 0) return answer;
  return prompt?.allowEmpty === true ? "" : null;
}
