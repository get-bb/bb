// do-code: as short as the composer's other placeholder; what a message can hold shows as it
// is written.
export const DISCONNECTED_COMPOSER_PLACEHOLDER = "Ask anything";

/** A thread that has messages asks for the next one; only a new thread asks for anything. */
export const NEW_THREAD_COMPOSER_PLACEHOLDER = "Ask anything";
export const FOLLOW_UP_COMPOSER_PLACEHOLDER = "Ask for a follow-up";
export const composerPlaceholder = (existingThread: boolean): string =>
  existingThread
    ? FOLLOW_UP_COMPOSER_PLACEHOLDER
    : NEW_THREAD_COMPOSER_PLACEHOLDER;
