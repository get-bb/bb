// agents: what the views show of an asset (a message's picture or file, a visual, media on a
// machine): the page's link to it (`state/pages.ts`, `pages.link`), made absolute on the
// server's origin.
import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "~/model/state/atomCommand";
import type { AssetResource } from "@bb-box/agents-shared/types";
import { AsyncResult, Atom } from "effect/reactivity";

import { pageLink, pageLinks, type PageLink } from "~/state/pages";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { usePreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { resolveAssetUrl } from "./resolveAssetUrl";

export { resolveAssetUrl };

const EMPTY_ASSET_URL_ATOM = Atom.make(
  AsyncResult.initial<never, never>(false),
).pipe(Atom.withLabel("asset-url:empty"));

export type AssetUrlState = (
  | { readonly _tag: "Loading" }
  | {
      readonly _tag: "Failure";
      readonly reason?: "missing-file-access";
    }
  | {
      readonly _tag: "Success";
      readonly url: string;
      readonly expiresAt: number;
    }
) & { readonly waiting?: boolean };

export const MISSING_FILE_ACCESS_MESSAGE =
  "This connection cannot read host files. Pair again with a new link to view it.";

function isFileResource(resource: AssetResource): boolean {
  return (
    resource._tag === "workspace-file" ||
    resource._tag === "media-file" ||
    resource._tag === "draft-workspace-file"
  );
}

function blockedAssetUrlState(
  resource: AssetResource | null,
  fileAccess: {
    readonly canReadFiles: boolean;
    readonly isPending: boolean;
    readonly error: string | null;
  },
): AssetUrlState | null {
  if (
    resource === null ||
    fileAccess.canReadFiles ||
    !isFileResource(resource)
  ) {
    return null;
  }
  if (fileAccess.isPending) return { _tag: "Loading" };
  return fileAccess.error === null
    ? { _tag: "Failure", reason: "missing-file-access" }
    : { _tag: "Failure" };
}

function assetUrlStateFromResult(
  result: AsyncResult.AsyncResult<PageLink, unknown>,
  httpBaseUrl: string | null,
): AssetUrlState {
  if (result._tag === "Failure") return { _tag: "Failure" };
  if (httpBaseUrl === null || result._tag !== "Success")
    return { _tag: "Loading" };
  const url = resolveAssetUrl(httpBaseUrl, result.value.url);
  if (url === null) return { _tag: "Failure" };
  return { _tag: "Success", url, expiresAt: result.value.expiresAt };
}

export function useAssetUrlState(
  resource: AssetResource | null,
): AssetUrlState {
  const blocked = blockedAssetUrlState(resource, useFilesystemReadAccess());
  const preparedConnection = usePreparedConnection();
  const result = useAtomValue(
    blocked !== null || resource === null
      ? EMPTY_ASSET_URL_ATOM
      : pageLink({ resource }),
  );
  if (blocked !== null) return blocked;
  return {
    ...assetUrlStateFromResult(result, preparedConnection?.httpBaseUrl ?? null),
    ...(result.waiting ? { waiting: true } : {}),
  };
}

export function useAssetUrlRefresh(
  resource: AssetResource | null,
): () => Promise<string | null> {
  const connection = usePreparedConnection();
  const httpBaseUrl = connection?.httpBaseUrl ?? null;
  const refresh = useAtomQueryRunner(pageLink, {
    reportFailure: false,
    refresh: true,
  });
  return async () => {
    if (resource === null || httpBaseUrl === null) return null;
    const result = await refresh({ resource });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return resolveAssetUrl(httpBaseUrl, result.value.url);
  };
}

export function useAssetUrls(
  resources: ReadonlyArray<AssetResource>,
): ReadonlyArray<string | null> {
  const preparedConnection = usePreparedConnection();
  const { canReadFiles } = useFilesystemReadAccess();
  const allowedResources = canReadFiles
    ? resources
    : resources.filter((resource) => !isFileResource(resource));
  const results = useAtomValue(
    pageLinks({
      resources: allowedResources,
    }),
  );
  if (preparedConnection === null) return resources.map(() => null);
  const urls: Array<string | null> = [];
  let resultIndex = 0;
  for (const resource of resources) {
    if (!canReadFiles && isFileResource(resource)) {
      urls.push(null);
      continue;
    }
    const result = results[resultIndex];
    resultIndex += 1;
    urls.push(
      result && AsyncResult.isSuccess(result)
        ? resolveAssetUrl(preparedConnection.httpBaseUrl, result.value.url)
        : null,
    );
  }
  return urls;
}
