import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as v from "valibot";
import {
  defineRpcContract,
  type StandardSchemaV1,
} from "../../rpc-contract.js";
import { createFakePluginHost } from "../index.js";

const exported = defineRpcContract({
  "usage.v1.get": {
    experimental_description: "Reads cached usage unless refresh is true.",
    input: z.object({
      refresh: z.boolean().describe("Request fresh measurements."),
    }),
    output: z.object({ percent: z.number() }),
  },
});

describe("discoverable RPC registration", () => {
  it("publishes descriptions and wire schemas while leaving other methods private", async () => {
    const { bb, harness } = createFakePluginHost();
    try {
      bb.rpc.register(
        exported,
        { "usage.v1.get": () => ({ percent: 42 }) },
        {
          experimental_discoverable: true,
          experimental_description: "Shared accounts",
        },
      );
      bb.rpc.register(
        { private: { input: z.null(), output: z.null() } },
        { private: () => null },
        {
          experimental_description:
            "A description alone does not publish this method.",
        },
      );
      expect(harness.registrations.experimental_publishedRpcMethods).toEqual([
        {
          method: "usage.v1.get",
          registrationDescription: "Shared accounts",
          methodDescription: "Reads cached usage unless refresh is true.",
          inputSchema: expect.objectContaining({
            properties: {
              refresh: {
                type: "boolean",
                description: "Request fresh measurements.",
              },
            },
          }),
          outputSchema: expect.objectContaining({
            properties: { percent: { type: "number" } },
          }),
        },
      ]);
      await expect(
        harness.behavior.callRpc("private", null),
      ).resolves.toBeNull();
      await expect(
        harness.behavior.callRpc("usage.v1.get", { refresh: false }),
      ).resolves.toEqual({ percent: 42 });
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("publishes unwrapped Valibot schemas and still validates both sides", async () => {
    const { bb, harness } = createFakePluginHost();
    const contract = defineRpcContract({
      lookup: {
        input: v.strictObject({ id: v.pipe(v.string(), v.minLength(1)) }),
        output: v.object({
          size: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
        }),
      },
    });
    try {
      bb.rpc.register(
        contract,
        { lookup: ({ id }) => ({ size: id === "bad" ? -1 : id.length }) },
        { experimental_discoverable: true },
      );
      expect(
        harness.registrations.experimental_publishedRpcMethods,
      ).toMatchObject([
        {
          method: "lookup",
          inputSchema: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            properties: { id: { type: "string", minLength: 1 } },
            additionalProperties: false,
          },
          outputSchema: {
            properties: { size: { type: "integer", minimum: 0 } },
          },
        },
      ]);
      await expect(
        harness.behavior.callRpc("lookup", { id: "ok" }),
      ).resolves.toEqual({ size: 2 });
      await expect(
        harness.behavior.callRpc("lookup", { id: "" }),
      ).rejects.toMatchObject({
        code: "invalid_input",
        issues: [{ path: ["id"] }],
      });
      await expect(
        harness.behavior.callRpc("lookup", { id: "bad" }),
      ).rejects.toMatchObject({ code: "invalid_output" });
    } finally {
      await harness.dispose();
    }
  });

  it("does not silently weaken a Valibot contract for discovery", async () => {
    const { bb, harness } = createFakePluginHost();
    const contract = defineRpcContract({
      accept: {
        input: v.pipe(
          v.string(),
          v.check((value) => value.startsWith("ok")),
        ),
        output: v.null(),
      },
    });
    const handlers = { accept: () => null };
    try {
      expect(() =>
        bb.rpc.register(contract, handlers, {
          experimental_discoverable: true,
        }),
      ).toThrow(/cannot be published/);
      expect(harness.registrations.rpcMethods).toEqual([]);
      bb.rpc.register(contract, handlers);
      await expect(
        harness.behavior.callRpc("accept", "no"),
      ).rejects.toMatchObject({ code: "invalid_input" });
      await expect(
        harness.behavior.callRpc("accept", "ok!"),
      ).resolves.toBeNull();
    } finally {
      await harness.dispose();
    }
  });

  it("rejects unexportable methods atomically but accepts them without publication", async () => {
    const { bb, harness } = createFakePluginHost();
    const validator: StandardSchemaV1 = {
      "~standard": {
        version: 1,
        vendor: "validation-only",
        validate: (value) => ({ value }),
      },
    };
    const contract = defineRpcContract({
      first: { input: z.null(), output: z.null() },
      second: { input: validator, output: validator },
    });
    try {
      expect(() =>
        bb.rpc.register(
          contract,
          { first: () => null, second: () => null },
          { experimental_discoverable: true },
        ),
      ).toThrow('rpc method "second" cannot be published');
      expect(harness.registrations.rpcMethods).toEqual([]);
      expect(harness.registrations.experimental_publishedRpcMethods).toEqual(
        [],
      );
      bb.rpc.register(contract, { first: () => null, second: () => null });
      await expect(
        harness.behavior.callRpc("second", null),
      ).resolves.toBeNull();
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("replaces descriptors on reload and keeps null descriptions explicit", async () => {
    let host = createFakePluginHost();
    try {
      host = await host.harness.lifecycle.reload((bb) => {
        bb.rpc.register(
          exported,
          { "usage.v1.get": () => ({ percent: 42 }) },
          { experimental_discoverable: true },
        );
      });
      expect(
        host.harness.registrations.experimental_publishedRpcMethods[0]
          ?.registrationDescription,
      ).toBeNull();
      host = await host.harness.lifecycle.reload((bb) => {
        bb.rpc.register(
          { "usage.v2.get": { input: z.null(), output: z.null() } },
          { "usage.v2.get": () => null },
          { experimental_discoverable: true },
        );
      });
      expect(
        host.harness.registrations.experimental_publishedRpcMethods.map(
          (item) => item.method,
        ),
      ).toEqual(["usage.v2.get"]);
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
});
