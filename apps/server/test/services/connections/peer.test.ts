import { describe, expect, it, vi } from "vitest";
import {
  PEER_INTERFACE_VERSION,
  PEER_TARGET_TOO_OLD,
  PEER_UNKNOWN_METHOD,
  createConnectionPeer,
  type PeerHandlers,
} from "../../../src/services/connections/peer.js";

function peer(handlers: Partial<PeerHandlers> = {}) {
  const sent: unknown[] = [];
  const onProtocolError = vi.fn();
  const connection = createConnectionPeer(
    { send: (text) => sent.push(JSON.parse(text)) },
    {
      onHello: () => {},
      onRequest: async () => ({ ok: true }),
      onNote: () => {},
      onProtocolError,
      ...handlers,
    },
  );
  return { connection, sent, onProtocolError };
}

function hello(version: number, release = "0.51.0") {
  return JSON.stringify({
    t: "hello",
    interface: version,
    serverId: "srv_home",
    label: "bb on home",
    version: release,
  });
}

describe("connection peer interface", () => {
  it("announces its peer interface version in hello", () => {
    const { connection, sent } = peer();
    connection.hello({ serverId: "srv_laptop", label: "bb", version: "1" });
    expect(sent).toEqual([
      expect.objectContaining({
        t: "hello",
        interface: PEER_INTERFACE_VERSION,
      }),
    ]);
  });

  it("answers a method it does not know with the standard unknown-method error", async () => {
    const onRequest = vi.fn(async () => null);
    const { connection, sent } = peer({ onRequest });
    connection.receive(
      JSON.stringify({ t: "req", id: 7, method: "teleport", params: null }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      t: "res",
      id: 7,
      ok: false,
      error: { code: PEER_UNKNOWN_METHOD },
    });
    expect(onRequest).not.toHaveBeenCalled();
  });

  it("reports which release the target needs when it does not know a method", async () => {
    const { connection, sent } = peer();
    connection.receive(hello(PEER_INTERFACE_VERSION));
    const pending = connection.request("http", {});
    const request = sent.at(-1) as { id: number };
    connection.receive(
      JSON.stringify({
        t: "res",
        id: request.id,
        ok: false,
        error: { code: PEER_UNKNOWN_METHOD, message: "unknown" },
        detail: "fields added by newer peers are ignored",
      }),
    );
    await expect(pending).rejects.toMatchObject({
      code: PEER_TARGET_TOO_OLD,
      message: expect.stringMatching(
        /^bb on home runs bb 0\.51\.0, which is too old for this\. Update it to bb \S+ or later\.$/u,
      ),
    });
  });

  it("refuses a peer older than the oldest interface it speaks", () => {
    const onHello = vi.fn();
    const { connection, onProtocolError } = peer({ onHello });
    connection.receive(hello(0, "0.40.0"));
    expect(onProtocolError).toHaveBeenCalledWith(
      expect.stringContaining("bb on home runs bb 0.40.0, which is too old"),
    );
    expect(onHello).not.toHaveBeenCalled();
  });

  it("accepts a newer peer's hello with fields it does not know", () => {
    const onHello = vi.fn();
    const { connection, onProtocolError } = peer({ onHello });
    connection.receive(
      JSON.stringify({
        ...JSON.parse(hello(PEER_INTERFACE_VERSION + 1)),
        capabilities: ["future"],
      }),
    );
    expect(onProtocolError).not.toHaveBeenCalled();
    expect(onHello).toHaveBeenCalledWith(
      expect.objectContaining({ interface: PEER_INTERFACE_VERSION + 1 }),
    );
  });
});
