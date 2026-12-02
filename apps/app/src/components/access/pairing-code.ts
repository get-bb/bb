const PAIRING_CODE_LENGTH = 10;

export function formatPairingCodeInput(raw: string): string {
  const compact = raw
    .toUpperCase()
    .replace(/[^0-9A-Z]/gu, "")
    .slice(0, PAIRING_CODE_LENGTH);
  return compact.length > 5
    ? `${compact.slice(0, 5)}-${compact.slice(5)}`
    : compact;
}

export function isCompletePairingCode(code: string): boolean {
  return code.replace(/-/gu, "").length === PAIRING_CODE_LENGTH;
}

export function pairingCodeFromHash(hash: string): string | null {
  const code = new URLSearchParams(hash.replace(/^#/u, "")).get("code");
  return code === null ? null : formatPairingCodeInput(code);
}

export function pairingLink(origin: string, code: string): string {
  return `${origin}/pair#code=${encodeURIComponent(code)}`;
}
