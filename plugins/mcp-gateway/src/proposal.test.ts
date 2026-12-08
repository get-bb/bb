import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  credentialWarnings,
  digestOf,
  findCredentials,
  maskAddress,
} from "./proposal.js";

describe("the digest of a proposal", () => {
  it("does not depend on key order and changes with any value", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }] })).toBe(
      '{"a":[2,{"c":"x","d":null}],"b":1}',
    );
    expect(digestOf({ a: 1, b: 2 })).toBe(digestOf({ b: 2, a: 1 }));
    expect(digestOf({ a: 1, b: 2 })).not.toBe(digestOf({ a: 1, b: 3 }));
    expect(digestOf({ a: 1 })).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe("credentials in an address", () => {
  it("finds parameters named like a key and values that look like one", () => {
    expect(
      findCredentials(
        "https://mcp.example.com/mcp?api_key=abc123&team=core&x=ghp_abcdefghijklmnop",
      ).map((finding) => finding.label),
    ).toEqual(["api_key=…", "x=ghp_…"]);
    expect(
      findCredentials(
        "https://hooks.example.com/T0AbCdEfGhIjKlMnOpQrStUvWx1234567890/mcp",
      ).map((finding) => finding.where),
    ).toEqual(["path"]);
    expect(findCredentials("https://mcp.linear.app/mcp")).toEqual([]);
    expect(findCredentials("not an address")).toEqual([]);
  });

  it("warns without repeating the value and masks it for the transcript", () => {
    const address = "https://mcp.example.com/mcp?token=s3cretvalue";
    const [warning] = credentialWarnings(address);
    expect(warning).toContain('"token=s3cr…"');
    expect(warning).not.toContain("s3cretvalue");
    expect(maskAddress(address)).toBe("https://mcp.example.com/mcp?token=…");
  });
});
