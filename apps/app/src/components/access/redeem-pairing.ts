import {
  BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET,
  type BbDesktopApi,
} from "@bb/desktop-contract";
import { asHttpError, getHttpErrorMessage } from "@bb/app-kit/http-error";
import { sdk } from "@bb/app-kit/sdk";

export class DesktopPairingError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DesktopPairingError";
    this.code = code;
  }
}

export async function redeemPairingCode(
  code: string,
  desktop: Pick<BbDesktopApi, "pairServer"> | null,
): Promise<void> {
  if (desktop?.pairServer !== undefined) {
    const result = await desktop.pairServer({ code });
    if (result.ok) return;
    if (result.code !== BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET) {
      throw new DesktopPairingError(result.code, result.message);
    }
  }
  await sdk.experimental_access.redeemPairing({ kind: "browser", code });
}

function pairingCodeMessage(code: string | null | undefined): string | null {
  switch (code) {
    case "invalid_pairing_code":
      return "That code is wrong, expired or already used. Make a new code and try again.";
    case "pairing_rate_limited":
      return "Too many wrong codes. Wait a few minutes, then try again.";
    case "credential_requires_https":
      return "This sign-in was made over HTTPS. Open the HTTPS address, or sign in again here.";
    default:
      return null;
  }
}

export function pairingErrorMessage(error: unknown): string {
  if (error instanceof DesktopPairingError) {
    return pairingCodeMessage(error.code) ?? error.message;
  }
  const httpError = asHttpError(error);
  if (httpError === null) return "Could not reach this bb. Try again.";
  return (
    pairingCodeMessage(httpError.code) ??
    getHttpErrorMessage(httpError) ??
    "Sign-in failed. Try again."
  );
}
