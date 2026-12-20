import { describe, expect, it } from "vitest";
import { appDocument, buildAppCsp, normalizeDeclaredOrigin } from "./csp.js";

const BB = ["http://localhost:26467", "https://bee.getbb.app"];

function directive(policy: string, name: string): string | undefined {
  return policy
    .split("; ")
    .find((entry) => entry.startsWith(`${name} `))
    ?.slice(name.length + 1);
}

describe("the CSP bb builds for an app", () => {
  it("is the spec's restrictive default, tightened, when the page declares nothing", () => {
    const { policy, applied, refused } = buildAppCsp(undefined, BB);
    expect(policy.split("; ")).toEqual([
      "default-src 'none'",
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      "img-src data:",
      "media-src data:",
      "font-src 'none'",
      "connect-src 'none'",
      "frame-src 'none'",
      "base-uri 'none'",
      "object-src 'none'",
      "form-action 'none'",
      "worker-src 'none'",
      "manifest-src 'none'",
    ]);
    expect(applied).toEqual({
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });
    expect(refused).toEqual([]);
  });

  it("puts each declared list in its own directives and reports what it applied", () => {
    const { policy, applied } = buildAppCsp(
      {
        connectDomains: ["https://api.example.com", "wss://live.example.com"],
        resourceDomains: [
          "https://*.cdn.example.net",
          "https://cdn.example.net",
        ],
        frameDomains: ["https://player.example.org"],
        baseUriDomains: ["https://static.example.com:8443"],
      },
      BB,
    );
    expect(directive(policy, "connect-src")).toBe(
      "https://api.example.com wss://live.example.com",
    );
    for (const name of ["script-src", "style-src"]) {
      expect(directive(policy, name)).toBe(
        "'unsafe-inline' https://*.cdn.example.net https://cdn.example.net",
      );
    }
    expect(directive(policy, "img-src")).toBe(
      "data: https://*.cdn.example.net https://cdn.example.net",
    );
    expect(directive(policy, "font-src")).toBe(
      "https://*.cdn.example.net https://cdn.example.net",
    );
    expect(directive(policy, "frame-src")).toBe("https://player.example.org");
    expect(directive(policy, "base-uri")).toBe(
      "https://static.example.com:8443",
    );
    expect(applied.connectDomains).toEqual([
      "https://api.example.com",
      "wss://live.example.com",
    ]);
  });

  it("refuses anything that would loosen it: wildcards, schemes, keywords, plain http, addresses and bb itself", () => {
    const hostile = [
      "*",
      "https://*",
      "https:",
      "data:",
      "blob:",
      "'unsafe-eval'",
      "'self'",
      "http://api.example.com",
      "https://127.0.0.1",
      "https://localhost:3000",
      "https://printer.local",
      "https://bee.getbb.app",
      "https://*.getbb.app",
      "https://api.example.com/path",
      "https://api.example.com; script-src *",
      'https://a.example.com" onload="x',
      "javascript://example.com",
    ];
    const { policy, applied, refused } = buildAppCsp(
      { connectDomains: hostile, resourceDomains: hostile },
      BB,
    );
    expect(applied.connectDomains).toEqual([]);
    expect(applied.resourceDomains).toEqual([]);
    expect(refused).toHaveLength(hostile.length * 2);
    expect(policy).not.toMatch(
      /unsafe-eval|'self'|\*(?!\.)|blob:|https?:(?!\/\/)/u,
    );
    expect(directive(policy, "connect-src")).toBe("'none'");
  });

  it("never lets bb's own origin through, even when a wildcard covers it", () => {
    expect(normalizeDeclaredOrigin("https://bee.getbb.app", BB)).toBeNull();
    expect(normalizeDeclaredOrigin("https://*.getbb.app", BB)).toBeNull();
    expect(normalizeDeclaredOrigin("https://getbb.app", BB)).toBe(
      "https://getbb.app",
    );
    expect(normalizeDeclaredOrigin("HTTPS://API.Example.COM/", BB)).toBe(
      "https://api.example.com",
    );
  });

  it("keeps at most 32 origins per list", () => {
    const many = Array.from(
      { length: 40 },
      (_, index) => `https://h${index}.example.com`,
    );
    const { applied, refused } = buildAppCsp({ connectDomains: many }, BB);
    expect(applied.connectDomains).toHaveLength(32);
    expect(refused).toHaveLength(8);
  });
});

describe("the document bb hands the frame", () => {
  const policy = buildAppCsp(undefined, BB).policy;

  it("puts the policy first, after the doctype, ahead of anything the page wrote", () => {
    const html = "<!DOCTYPE html><html><head><script>1</script></head></html>";
    const document = appDocument(html, policy, "token", BB[0]);
    expect(
      document.startsWith(
        '<!DOCTYPE html><meta http-equiv="Content-Security-Policy"',
      ),
    ).toBe(true);
    const bootstrap = document.indexOf("<script data-token=");
    expect(document.indexOf("Content-Security-Policy")).toBeLessThan(bootstrap);
    expect(bootstrap).toBeLessThan(document.indexOf("<script>1</script>"));
  });

  it("adds a doctype to a page without one, and escapes the policy as an attribute", () => {
    const document = appDocument("<p>hi</p>", 'a"b<c>', "token", BB[0]);
    expect(
      document.startsWith(
        '<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="a&quot;b&lt;c&gt;"><meta name="referrer" content="no-referrer"><script ',
      ),
    ).toBe(true);
    expect(document.endsWith("</script><p>hi</p>")).toBe(true);
  });
});
