import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@bb-box/agents-shared/types";
import type { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { executeAtomQuery, squashAtomCommandFailure } from "./atomCommand.ts";

export type PersistedAttachmentVerification =
  | { readonly status: "verified" }
  | { readonly status: "missing" }
  | { readonly status: "failed"; readonly error: unknown };

/**
 * Pending uploads expire: asking for the upload's link says whether it is still there. A link
 * refused as missing (`isMissing`) is the signal to upload the bytes again rather than retry the
 * lookup.
 */
export async function verifyPersistedAttachmentUpload<A, E>(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly linkOf: (resource: {
    readonly _tag: "attachment";
    readonly attachmentId: string;
  }) => Atom.Atom<AsyncResult.AsyncResult<A, E>>;
  readonly isMissing: (error: unknown) => boolean;
  readonly attachmentId: string;
}): Promise<PersistedAttachmentVerification> {
  const result = await executeAtomQuery(
    input.registry,
    input.linkOf({ _tag: "attachment", attachmentId: input.attachmentId }),
    // `refresh` forces a server round trip: the link query atom caches
    // results (SWR), so a retry right after a transient failure would
    // otherwise re-observe the cached failure and never ask the server.
    { reportFailure: false, reportDefect: false, refresh: true },
  );
  if (result._tag === "Success") {
    return { status: "verified" };
  }
  const error = squashAtomCommandFailure(result);
  return input.isMissing(error)
    ? { status: "missing" }
    : { status: "failed", error };
}

export interface AttachmentByteUpload {
  readonly done: Promise<void>;
  readonly abort: () => void;
}

export type AttachmentUploadCycleResult =
  | { readonly status: "uploaded"; readonly attachmentId: string }
  | { readonly status: "cancelled"; readonly attachmentId: string | null }
  | {
      readonly status: "failed";
      readonly step: "mint" | "resolve-url" | "transfer";
      readonly attachmentId: string | null;
      readonly error: unknown;
    };

/**
 * The cycle never deletes the minted pending upload on failure: callers keep the returned
 * `attachmentId` and decide between retry and release. The one exception is `onMinted`
 * returning `"cancel"`, where the caller already abandoned the upload and the fresh mint is
 * deleted before returning.
 */
export async function runAttachmentUploadCycle(input: {
  /** A place for the upload's bytes: its id, and where to post them. */
  readonly place: () => Promise<{ readonly id: string; readonly url: string }>;
  /** Let go of an upload that is not wanted after all. */
  readonly remove: (attachmentId: string) => void;
  readonly resolveUploadUrl: (url: string) => string | null;
  readonly transport: (url: string) => AttachmentByteUpload;
  readonly onMinted?: (attachmentId: string) => "continue" | "cancel";
  readonly onTransferStart?: (abort: () => void) => void;
}): Promise<AttachmentUploadCycleResult> {
  let minted: { readonly id: string; readonly url: string };
  try {
    minted = await input.place();
  } catch (error) {
    return { status: "failed", step: "mint", attachmentId: null, error };
  }
  const attachmentId = minted.id;
  if (input.onMinted?.(attachmentId) === "cancel") {
    input.remove(attachmentId);
    return { status: "cancelled", attachmentId };
  }

  const url = input.resolveUploadUrl(minted.url);
  if (!url) {
    return {
      status: "failed",
      step: "resolve-url",
      attachmentId,
      error: new Error("The environment is not connected."),
    };
  }

  const transfer = input.transport(url);
  input.onTransferStart?.(transfer.abort);
  try {
    await transfer.done;
  } catch (error) {
    return { status: "failed", step: "transfer", attachmentId, error };
  }
  return { status: "uploaded", attachmentId };
}

/**
 * The contract caps what a turn may reference, so a larger advertised value must not admit
 * files the send would then refuse.
 */
export function clampFileAttachmentUploadBytes(
  advertisedMaxUploadBytes: number,
): number {
  return Math.min(advertisedMaxUploadBytes, PROVIDER_SEND_TURN_MAX_FILE_BYTES);
}

export function formatAttachmentSize(sizeBytes: number): string {
  return sizeBytes >= 1024 * 1024
    ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(sizeBytes / 1024))} KB`;
}

export function fileAttachmentTooLargeMessage(
  name: string,
  maxUploadBytes: number,
): string {
  const maxUploadSize =
    maxUploadBytes >= 1024 * 1024 && maxUploadBytes % (1024 * 1024) === 0
      ? `${maxUploadBytes / (1024 * 1024)} MB`
      : maxUploadBytes >= 1024 && maxUploadBytes % 1024 === 0
        ? `${maxUploadBytes / 1024} KB`
        : `${maxUploadBytes} ${maxUploadBytes === 1 ? "byte" : "bytes"}`;
  return `'${name}' exceeds the ${maxUploadSize} attachment limit.`;
}
