import type { Href } from "expo-router";
import { describe, expect, it } from "vitest";
import { addServerPath } from "@/lib/links";
import { resolveShellIncomingLink } from "@/lib/shell/shell-links";
import { addServerHref, webViewShellHref } from "./hrefs";

const serverUrl = "https://bb.example.test";
const text = "Try C++ & C# at https://example.test/?a=1&b=2";
const path = `/?initialPrompt=${encodeURIComponent(text)}`;

function localSearchParam(href: Href, name: string) {
  if (typeof href !== "string") throw new Error("Expected a route string");
  const value = new URL(href, serverUrl).searchParams.get(name);
  if (value === null) throw new Error("Missing route parameter");
  return decodeURIComponent(value);
}

describe("nested paths after Expo Router's useLocalSearchParams decoding", () => {
  it("preserves shared text containing query delimiters", () => {
    const href = webViewShellHref({ path });
    const promptPath = localSearchParam(href, "path");
    expect(
      new URL(promptPath, serverUrl).searchParams.get("initialPrompt"),
    ).toBe(text);
  });

  it("preserves literal escapes across live enrollment without changing server fields", () => {
    const destination = "/threads/a%2Fb?q=100%25+%2526&x=%23";
    const next = webViewShellHref({ profileId: "p1", path: destination });
    if (typeof next !== "string") throw new Error("Expected a route string");
    const enrollment = addServerHref({ serverUrl, next });
    expect(localSearchParam(enrollment, "serverUrl")).toBe(serverUrl);
    const restored = localSearchParam(enrollment, "next");
    expect(restored).toBe(next);
    expect(localSearchParam(restored, "profileId")).toBe("p1");
    expect(localSearchParam(restored, "path")).toBe(destination);
  });

  it("does not add nested escapes to an ordinary query field", () => {
    const mounted = serverUrl + "/my%20server";
    const href = addServerPath({ serverUrl: mounted, next: "/" });
    const params = new URL(href, serverUrl).searchParams;
    expect(params.get("serverUrl")).toBe(mounted);
    expect(params.has("next")).toBe(false);
  });

  it("prefills the add-server screen and remembers where to go next", () => {
    expect(
      addServerPath({
        serverUrl: "https://bee.getbb.app",
        next: "/webview?path=%2Fthreads",
      }),
    ).toBe(
      "/settings/servers/add?serverUrl=https%3A%2F%2Fbee.getbb.app&next=%2Fwebview%3Fpath%3D%25252Fthreads",
    );
  });

  it.each([true, false])(
    "preserves the inner query on a link (saved server: %s)",
    (saved) => {
      const resolution = resolveShellIncomingLink(serverUrl + path, {
        profiles: saved ? [{ id: "p1", serverUrl }] : [],
        activeProfileId: "p1",
        developerRoutesEnabled: false,
      });
      if (resolution.kind === "passthrough")
        throw new Error("Expected a shell route");
      const href =
        resolution.kind === "unknown-server"
          ? localSearchParam(
              addServerPath({
                serverUrl: resolution.serverUrl,
                next: resolution.path,
              }),
              "next",
            )
          : resolution.path;
      expect(localSearchParam(href, "path")).toBe(path);
    },
  );
});
