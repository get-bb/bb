import { useSyncExternalStore } from "react";
import { z } from "zod";
import {
  HAPTIC_KINDS,
  NATIVE_REQUEST_TIMEOUT_MESSAGE,
  parseBridgeSharePayload,
  type HapticKind,
  type SafeAreaInsets,
} from "@bb/mobile-bridge";
import type {
  ExperimentalNativeShell,
  ExperimentalNativeShellCapability,
  ExperimentalNativeShellSharePayload,
  ExperimentalNativeShellShareOutcome,
} from "@get-bb/plugin-sdk";
import { getNativeShell, type NativeShell } from "./native-shell";

const PUBLIC_CAPABILITIES: ReadonlySet<string> =
  new Set<ExperimentalNativeShellCapability>(["haptic", "share", "safe-area"]);
const HAPTIC_KIND_SET: ReadonlySet<string> = new Set<HapticKind>(HAPTIC_KINDS);
const shareResultSchema = z.object({ shared: z.boolean() });

function playHaptic(shell: NativeShell, kind: string): void {
  if (!shell.has("haptic") || !HAPTIC_KIND_SET.has(kind)) return;
  shell.post({ type: "haptic", kind });
}

async function openShareSheet(
  shell: NativeShell,
  payload: ExperimentalNativeShellSharePayload,
): Promise<ExperimentalNativeShellShareOutcome> {
  if (!shell.has("share")) return "unavailable";
  const parsed = parseBridgeSharePayload(payload);
  if (parsed === null) return "failed";
  try {
    const result = shareResultSchema.safeParse(
      await shell.request("share", parsed),
    );
    if (!result.success) return "failed";
    return result.data.shared ? "shared" : "dismissed";
  } catch (error) {
    return error instanceof Error &&
      error.message === NATIVE_REQUEST_TIMEOUT_MESSAGE
      ? "unknown"
      : "failed";
  }
}

function createPublicNativeShell(shell: NativeShell): ExperimentalNativeShell {
  return {
    platform: shell.handshake.platform,
    appVersion: shell.handshake.appVersion,
    has: (capability) =>
      PUBLIC_CAPABILITIES.has(capability) && shell.has(capability),
    haptic: (kind) => playHaptic(shell, kind),
    share: (payload) => openShareSheet(shell, payload),
    safeArea: () => shell.safeArea(),
  };
}

let publicShell: { shell: NativeShell; api: ExperimentalNativeShell } | null =
  null;

export function getPublicNativeShell(): ExperimentalNativeShell | null {
  const shell = getNativeShell();
  if (shell === null) return null;
  if (publicShell?.shell !== shell) {
    publicShell = { shell, api: createPublicNativeShell(shell) };
  }
  return publicShell.api;
}

let safeAreaSnapshot: SafeAreaInsets | null = null;

function liveSafeAreaShell(): NativeShell | null {
  const shell = getNativeShell();
  return shell !== null && shell.has("safe-area") ? shell : null;
}

function readSafeArea(): SafeAreaInsets | null {
  const next = liveSafeAreaShell()?.safeArea() ?? null;
  if (
    next !== null &&
    safeAreaSnapshot !== null &&
    next.top === safeAreaSnapshot.top &&
    next.right === safeAreaSnapshot.right &&
    next.bottom === safeAreaSnapshot.bottom &&
    next.left === safeAreaSnapshot.left
  ) {
    return safeAreaSnapshot;
  }
  safeAreaSnapshot = next;
  return next;
}

function subscribeSafeArea(onChange: () => void): () => void {
  const shell = liveSafeAreaShell();
  if (shell === null) return () => {};
  return shell.subscribe((event) => {
    if (event.type === "safe-area") onChange();
  });
}

export function useNativeShellSafeArea(): SafeAreaInsets | null {
  return useSyncExternalStore(subscribeSafeArea, readSafeArea);
}
