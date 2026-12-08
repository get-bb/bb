import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import { parseOperationMessage } from "../src/parse-operation-message.js";

const THREAD_ID = "thr_fixauth";

describe("parseOperationMessage operation titles", () => {
  it("renders provider environment provenance and only opted-in values", () => {
    const event: ThreadEvent = {
      type: "provider.env-resolved",
      threadId: THREAD_ID,
      providerThreadId: "provider-thread-1",
      scope: { kind: "thread" },
      entries: [
        {
          name: "PLUGIN_TOKEN",
          source: { plugin: "auth-proxy" },
          reason: "Authenticate provider traffic",
        },
        {
          name: "PROXY_URL",
          source: { plugin: "auth-proxy" },
          value: "http://127.0.0.1:3334/proxy",
          reason: "Route provider traffic",
        },
      ],
    };
    const message = parseOperationMessage(
      event,
      {
        id: "event-provider-env",
        seq: 1,
        createdAt: 1,
      },
      { includeDiagnosticOperations: true, threadName: "" },
    );

    expect(
      parseOperationMessage(event, { id: "hidden", seq: 1, createdAt: 1 }),
    ).toBeNull();
    expect(message).toMatchObject({
      kind: "operation",
      title: "Provider environment resolved",
      detail: [
        "PLUGIN_TOKEN (auth-proxy) — Authenticate provider traffic",
        "PROXY_URL=http://127.0.0.1:3334/proxy (auth-proxy) — Route provider traffic",
      ].join("\n"),
    });
  });
});
