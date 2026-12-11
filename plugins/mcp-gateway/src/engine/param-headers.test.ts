import { afterEach, describe, expect, it } from "vitest";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import {
  decodeParamHeader,
  headerDeclarations,
  paramHeaderMismatch,
} from "./param-headers.js";

let rig: TestRig | undefined;

afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const regionSchema = {
  type: "object",
  properties: { region: { type: "string", "x-mcp-header": "Region" } },
};

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

describe("Mcp-Param headers", () => {
  it("finds the declarations reachable through properties", () => {
    expect(
      headerDeclarations({
        type: "object",
        properties: {
          region: { type: "string", "x-mcp-header": "Region" },
          count: { type: "integer", "x-mcp-header": "Count" },
          nested: {
            type: "object",
            properties: {
              flag: { type: "boolean", "x-mcp-header": "Flag" },
            },
          },
          list: {
            type: "array",
            items: { type: "string", "x-mcp-header": "Item" },
          },
          blob: { type: "object", "x-mcp-header": "Blob" },
        },
      }),
    ).toEqual([
      { path: ["region"], header: "Region", type: "string" },
      { path: ["count"], header: "Count", type: "integer" },
      { path: ["nested", "flag"], header: "Flag", type: "boolean" },
    ]);
  });

  it("decodes the Base64 form and refuses a broken one", () => {
    expect(decodeParamHeader("eu-west-1")).toBe("eu-west-1");
    expect(decodeParamHeader("=?base64?ZXUtd2VzdC0x?=")).toBe("eu-west-1");
    expect(decodeParamHeader("=?base64?ZXUtd2VzdC0x=?=")).toBeUndefined();
    expect(decodeParamHeader("=?base64?ZXUt*2VzdC0x?=")).toBeUndefined();
    expect(decodeParamHeader("=?base64?ZXUtd2VzdC0x")).toBe(
      "=?base64?ZXUtd2VzdC0x",
    );
  });

  it("names a missing, broken or different header", () => {
    const args = { region: "eu-west-1" };
    expect(paramHeaderMismatch(regionSchema, args, headers({}))?.cell).toBe(
      "param-header-missing",
    );
    expect(
      paramHeaderMismatch(
        regionSchema,
        args,
        headers({ "mcp-param-region": "=?base64?ZXU=x?=" }),
      )?.cell,
    ).toBe("param-header-invalid-encoding");
    expect(
      paramHeaderMismatch(
        regionSchema,
        args,
        headers({ "mcp-param-region": "us-east-1" }),
      ),
    ).toEqual({
      cell: "param-header-mismatch",
      header: "Mcp-Param-Region",
      body: 'the Mcp-Param-Region header decodes to "us-east-1" but the body carries region="eu-west-1"',
    });
    expect(
      paramHeaderMismatch(
        regionSchema,
        args,
        headers({ "mcp-param-region": "eu-west-1" }),
      ),
    ).toBeNull();
    expect(paramHeaderMismatch(regionSchema, {}, headers({}))).toBeNull();
    expect(
      paramHeaderMismatch(regionSchema, { region: null }, headers({})),
    ).toBeNull();
  });

  it("compares numbers by value and booleans by their lowercase text", () => {
    const schema = {
      type: "object",
      properties: {
        count: { type: "number", "x-mcp-header": "Count" },
        flag: { type: "boolean", "x-mcp-header": "Flag" },
      },
    };
    expect(
      paramHeaderMismatch(
        schema,
        { count: 1.5, flag: true },
        headers({ "mcp-param-count": "1.50", "mcp-param-flag": "true" }),
      ),
    ).toBeNull();
    expect(
      paramHeaderMismatch(
        schema,
        { count: 2, flag: true },
        headers({ "mcp-param-count": "2", "mcp-param-flag": "True" }),
      )?.cell,
    ).toBe("param-header-mismatch");
  });

  it("rejects a passthrough call whose header and body disagree before it reaches the server", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const view = { kind: "connection", slug: "fake" } as const;
    const attempts: Record<string, string>[] = [
      {},
      { "mcp-param-region": "us-east-1" },
      { "mcp-param-region": "=?base64?ZXUtd2VzdC0x=?=" },
    ];
    for (const sent of attempts) {
      const reply = await modernRequest(rig.gateway, {
        view,
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "region_lookup", arguments: { region: "eu-west-1" } },
        headers: sent,
      });
      expect(reply.status).toBe(400);
      expect(reply.error?.code).toBe(-32020);
    }
    expect(
      rig.servers.fake?.received.filter(
        (request) => request.rpcMethod === "tools/call",
      ),
    ).toEqual([]);
    const accepted = await modernRequest(rig.gateway, {
      view,
      principal: ANONYMOUS,
      method: "tools/call",
      params: { name: "region_lookup", arguments: { region: "eu-west-1" } },
      headers: { "mcp-param-region": "=?base64?ZXUtd2VzdC0x?=" },
    });
    expect(accepted.status).toBe(200);
    expect(JSON.stringify(accepted.result)).toContain("region: eu-west-1");
  });

  it("leaves a tool without x-mcp-header, and a call without Mcp-Param headers, as they were", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "connection", slug: "fake" },
      principal: ANONYMOUS,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hello" } },
      headers: { "mcp-param-region": "anything" },
    });
    expect(reply.status).toBe(200);
    expect(reply.error).toBeUndefined();
    const plain = await modernRequest(rig.gateway, {
      view: { kind: "connection", slug: "fake" },
      principal: ANONYMOUS,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hello" } },
    });
    expect(plain.status).toBe(200);
    expect(plain.result).toEqual(reply.result);
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
    });
    const aggregate = await client.callTool({
      name: "fake__region_lookup",
      arguments: { region: "eu-west-1" },
    });
    expect(firstText(aggregate)).toBe("region: eu-west-1");
  });
});
