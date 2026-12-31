import { describe, expect, it } from "vitest";
import { isBbServerPage, leavesBbServer } from "../src/desktop-window-trust.js";

const LOCAL = "http://127.0.0.1:38886";

describe("isBbServerPage", () => {
  it.each([
    ["the server's own page", `${LOCAL}/threads/1`, LOCAL, true],
    ["another site", "https://attacker.test/", LOCAL, false],
    ["another port on the same host", "http://127.0.0.1:8080/", LOCAL, false],
    [
      "a lookalike host",
      "https://bb.example.com.attacker.test/",
      "https://bb.example.com",
      false,
    ],
    [
      "credentials that look like the server",
      "http://127.0.0.1:38886@attacker.test/",
      LOCAL,
      false,
    ],
    ["a local view", "data:text/html,hi", LOCAL, false],
    ["any page before a server loads", LOCAL, "data:text/html,hi", false],
    ["any page with no server", LOCAL, null, false],
    [
      "an https upgrade of a saved http address",
      "https://bb.example.com/",
      "http://bb.example.com",
      true,
    ],
    [
      "a downgrade to http",
      "http://bb.example.com/",
      "https://bb.example.com",
      false,
    ],
  ])("%s", (_name, pageUrl, serverUrl, expected) => {
    expect(isBbServerPage({ pageUrl, serverUrl })).toBe(expected);
  });
});

describe("leavesBbServer", () => {
  const connect = {
    connectAccountUrl: "https://getbb.app",
    currentUrl: "https://bee.getbb.app/threads/1",
    serverUrl: "https://bee.getbb.app",
  };
  it.each([
    ["https://bee.getbb.app/settings", false],
    ["https://getbb.app/dashboard?returnTo=x", false],
    ["https://other.example/threads/1?bbServerMove=move_1", false],
    ["https://evil.getbb.app/", true],
    ["https://attacker.test/", true],
    ["file:///etc/passwd", true],
  ])("from the bb app to %s: %s", (targetUrl, expected) => {
    expect(leavesBbServer({ ...connect, targetUrl })).toBe(expected);
  });

  it("keeps the Connect account site out of a window on another server", () => {
    expect(
      leavesBbServer({
        ...connect,
        currentUrl: `${LOCAL}/`,
        serverUrl: LOCAL,
        targetUrl: "https://getbb.app/dashboard",
      }),
    ).toBe(true);
  });

  it("lets a sign-in page continue its own flow", () => {
    expect(
      leavesBbServer({
        ...connect,
        currentUrl: "https://getbb.app/dashboard",
        targetUrl: "https://github.com/login/oauth/authorize",
      }),
    ).toBe(false);
  });
});
