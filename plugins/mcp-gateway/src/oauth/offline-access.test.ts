import { describe, expect, it } from "vitest";
import { requestOfflineAccess } from "./offline-access.js";

const authorize = () =>
  new URL(
    "https://auth.example/authorize?response_type=code&client_id=bb&scope=a+b",
  );

describe("requestOfflineAccess", () => {
  it("asks Google for offline access on a consent screen", () => {
    const url = new URL(
      "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=bb",
    );
    requestOfflineAccess(url, "https://accounts.google.com");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("client_id")).toBe("bb");
  });

  it("leaves other issuers' URLs unchanged", () => {
    const url = authorize();
    const before = url.href;
    requestOfflineAccess(url, "https://auth.example");
    expect(url.href).toBe(before);
  });

  it("does not match look-alike hosts", () => {
    const url = authorize();
    const before = url.href;
    requestOfflineAccess(url, "https://accounts.google.com.evil.example");
    expect(url.href).toBe(before);
  });

  it("ignores an issuer that is not a URL", () => {
    const url = authorize();
    const before = url.href;
    requestOfflineAccess(url, "not a url");
    expect(url.href).toBe(before);
  });
});
