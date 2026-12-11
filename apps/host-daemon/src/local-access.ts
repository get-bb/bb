import { readLocalAccessTokenSync } from "@bb/config/local-access-token";

export function localAccessTokenSource(
  dataDir: string,
): (() => string | null) | undefined {
  return readLocalAccessTokenSync(dataDir) === null
    ? undefined
    : () => readLocalAccessTokenSync(dataDir);
}
