import { describe, expect, it } from "vite-plus/test";

import { getProjectFaviconCacheKey } from "./projectFavicon.ts";

describe("project favicon", () => {
  it("uses the project and versioned filename as the cache identity", () => {
    const firstUrl =
      "https://environment.example/api/assets/first-signed-token/v1-20-favicon.svg";
    const refreshedUrl =
      "https://environment.example/api/assets/refreshed-signed-token/v1-20-favicon.svg";

    expect(getProjectFaviconCacheKey("/workspace", firstUrl)).toBe(
      getProjectFaviconCacheKey("/workspace", refreshedUrl),
    );
    expect(getProjectFaviconCacheKey("/workspace", firstUrl)).not.toBe(
      getProjectFaviconCacheKey(
        "/workspace",
        "https://environment.example/api/assets/refreshed-signed-token/v2-20-favicon.svg",
      ),
    );
    expect(getProjectFaviconCacheKey("/workspace", firstUrl)).not.toBe(
      getProjectFaviconCacheKey("/other", firstUrl),
    );
  });
});
