const COMPOSER_REQUEST_NONCE_KEY = "__bbBrowseComposerRequestNonce";
export function nextComposerRequestNonce(): number {
  const holder = globalThis as typeof globalThis & {
    [COMPOSER_REQUEST_NONCE_KEY]?: number;
  };
  const next = (holder[COMPOSER_REQUEST_NONCE_KEY] ?? 0) + 1;
  holder[COMPOSER_REQUEST_NONCE_KEY] = next;
  return next;
}
