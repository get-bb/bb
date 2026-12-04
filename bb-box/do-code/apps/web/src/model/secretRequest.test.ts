import { describe, expect, it } from "vite-plus/test";

import {
  secretRequestDisplay,
  secretRequestNames,
  secretRequestFailureMessage,
  type SecretRequestItem,
} from "./secretRequest.ts";

describe("secretRequestDisplay", () => {
  it("shows the form only while pending and maps every answer to its outcome copy", () => {
    const display = (secretStatus: SecretRequestItem["secretStatus"]) =>
      secretRequestDisplay({ secretStatus }, "local");
    expect(display("pending")).toEqual({ kind: "pending" });
    expect(display("saved")).toEqual({
      kind: "answered",
      outcome: "saved",
      label: "Saved securely and kept private",
    });
    expect(display("declined")).toEqual({
      kind: "answered",
      outcome: "declined",
      label: "Declined",
    });
    expect(display("cancelled")).toEqual({
      kind: "answered",
      outcome: "ended",
      label: "Request ended",
    });
  });

  it("never offers the form for a request inherited from another thread", () => {
    expect(
      secretRequestDisplay({ secretStatus: "pending" }, "inherited"),
    ).toEqual({
      kind: "pending-elsewhere",
      label: "Waiting for an answer in the original thread",
    });
    expect(
      secretRequestDisplay({ secretStatus: "saved" }, "inherited"),
    ).toMatchObject({
      outcome: "saved",
    });
  });
});

describe("secretRequestNames", () => {
  it("is the fields' names in order", () => {
    expect(
      secretRequestNames({
        fields: [
          { name: "API_KEY", description: "From the dashboard" },
          { name: "API_SECRET", description: "" },
        ],
      }),
    ).toEqual(["API_KEY", "API_SECRET"]);
  });
});

describe("secretRequestFailureMessage", () => {
  it("passes through server errors but hides anything that could echo the payload", () => {
    expect(
      secretRequestFailureMessage(
        Object.assign(new Error("This secret request was already answered."), {
          _tag: "SecretAnswerRefusal",
        }),
      ),
    ).toBe("This secret request was already answered.");
    expect(
      secretRequestFailureMessage(new Error('Expected string, got "whsec_1"')),
    ).toBe("Could not answer the request. Try again.");
    expect(secretRequestFailureMessage(undefined)).toBe(
      "Could not answer the request. Try again.",
    );
  });
});
