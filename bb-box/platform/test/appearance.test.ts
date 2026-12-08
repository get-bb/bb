/**
 * A person's Appearance (src/appearance.ts): light, dark or as the system is, theirs alone, kept
 * by the platform, read with `/shell/me`, and written into the shell's page as it is served, so
 * that its first paint is already as they chose. Anyone else's page, and a page with no session,
 * is served as built: as the system is.
 */
import { afterAll, expect, test } from "vitest";
import { appsDir, cleanUp, helloApp, Person, withTwo } from "./platform.ts";

afterAll(cleanUp);

/** The shell's page at `path` as `who` is served it: its <html> tag and its color-scheme. */
const served = async (who: Person, path: string) => {
  const response = await fetch(who.url + path, {
    // As a browser asks for a page.
    headers: {
      accept: "text/html",
      ...(who.cookies.size > 0 ? { cookie: who.cookieHeader() } : {}),
    },
  });
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("cache-control")).toBe("no-cache");
  const html = await response.text();
  return {
    html: /<html[^>]*>/.exec(html)?.[0],
    scheme: /<meta name="color-scheme" content="([^"]*)"/.exec(html)?.[1],
  };
};

test("a person's Appearance is theirs, kept, and the shell's page is served drawn as they chose", async () => {
  const { platform, ada, bea } = await withTwo({ apps: appsDir(helloApp) });
  expect((await ada.call("GET", "/shell/me")).body.appearance).toBe("system");
  for (const path of ["/", "/a/hello/route", "/settings/appearance"])
    expect(await served(ada, path)).toEqual({
      html: '<html lang="en" data-astryx-theme="bb">',
      scheme: "light dark",
    });

  for (const wrong of [{}, { appearance: "blue" }, { appearance: null }])
    expect((await ada.call("POST", "/shell/appearance", wrong)).status).toBe(
      400,
    );
  const chosen = await ada.call("POST", "/shell/appearance", {
    appearance: "dark",
  });
  expect(chosen.status).toBe(200);
  expect(chosen.body).toEqual({ appearance: "dark" });
  expect((await ada.call("GET", "/shell/me")).body.appearance).toBe("dark");
  for (const path of ["/", "/a/hello/route", "/settings/appearance"])
    expect(await served(ada, path)).toEqual({
      html: '<html data-theme="dark" lang="en" data-astryx-theme="bb">',
      scheme: "dark",
    });

  // Bea's, and a page with no session, are as built.
  expect((await bea.call("GET", "/shell/me")).body.appearance).toBe("system");
  expect((await served(bea, "/")).scheme).toBe("light dark");
  expect((await served(new Person(platform.url), "/")).scheme).toBe(
    "light dark",
  );

  // Light, then as the system is again.
  await ada.call("POST", "/shell/appearance", { appearance: "light" });
  expect((await served(ada, "/")).scheme).toBe("light");
  await ada.call("POST", "/shell/appearance", { appearance: "system" });
  expect((await ada.call("GET", "/shell/me")).body.appearance).toBe("system");
  expect((await served(ada, "/")).scheme).toBe("light dark");

  // Signed out, it is not asked for, nor kept.
  const stranger = new Person(platform.url);
  expect(
    (await stranger.call("POST", "/shell/appearance", { appearance: "dark" }))
      .status,
  ).toBe(401);
});
