import { useAtomValue } from "@effect/atom-react";
import {
  PREVIEW_STREAM_BASE_PATH,
  type PreviewStreamAccess,
} from "~/model/preview/serverBrowserStream";
import { environmentEndpointUrl } from "~/model/environment";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "./session";

/**
 * Where a thread's previews stream from: the page's own server, which knows the browser by its
 * cookie. Null until the page's connection is being made.
 */
const previewStreamAccessAtom = Atom.make((get): PreviewStreamAccess | null => {
  const prepared = get(environmentSession.preparedConnectionAtom);
  if (prepared === null) return null;
  const httpBase = environmentEndpointUrl(prepared.httpBaseUrl, PREVIEW_STREAM_BASE_PATH);
  return { httpBase, wsBase: httpBase.replace(/^http/, "ws"), query: {}, credentials: true };
}).pipe(Atom.withLabel(`preview-stream-access`));

export function usePreviewStreamAccess(): PreviewStreamAccess | null {
  return useAtomValue(previewStreamAccessAtom);
}

export function refreshPreviewStreamAccess(): void {
  appAtomRegistry.refresh(previewStreamAccessAtom);
}

/** Where previews stream from, waiting up to ten seconds for the connection to be made. */
export function readPreviewStreamAccess(_refresh: boolean): Promise<PreviewStreamAccess | null> {
  const now = appAtomRegistry.get(previewStreamAccessAtom);
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve(null);
    }, 10_000);
    const stop = appAtomRegistry.subscribe(previewStreamAccessAtom, (access) => {
      if (access === null) return;
      clearTimeout(timer);
      stop();
      resolve(access);
    });
  });
}
