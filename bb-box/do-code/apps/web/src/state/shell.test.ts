import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { PageServerState } from "./connection";
import {
  createAllEnvironmentProjectSnapshotsReadyAtom,
  type EnvironmentShellStatus,
} from "./shell";

function serverState(present: boolean): PageServerState {
  return {
    isReady: true,
    server: present
      ? { label: "Do Code", httpBaseUrl: "https://do-code.example.test" }
      : null,
  };
}

function makeHarness() {
  const server = Atom.make<PageServerState>({ isReady: false, server: null });
  const shells = Atom.make<EnvironmentShellStatus>("empty");
  const ready = createAllEnvironmentProjectSnapshotsReadyAtom({
    serverAtom: server,
    statusAtom: shells,
  });
  const registry = AtomRegistry.make();
  return { server, shells, ready, registry };
}

describe("project snapshot readiness", () => {
  it("does not clear a saved scope while the server is not known yet", () => {
    const { server, ready, registry } = makeHarness();
    expect(registry.get(ready)).toBe(false);
    registry.set(server, serverState(false));
    expect(registry.get(ready)).toBe(false);
    registry.dispose();
  });

  it("waits for a live snapshot through offline startup and reconnect", () => {
    const { server, shells, ready, registry } = makeHarness();
    registry.set(server, serverState(true));
    registry.set(shells, "cached");
    expect(registry.get(ready)).toBe(false);
    registry.set(shells, "live");
    expect(registry.get(ready)).toBe(true);

    registry.set(shells, "cached");
    expect(registry.get(ready)).toBe(false);
    registry.set(shells, "live");
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });
});
