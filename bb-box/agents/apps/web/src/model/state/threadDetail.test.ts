import { ThreadId, type ScopedThreadRef } from "@bb-box/agents-shared/types";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import type { EnvironmentThreadState } from "./threads.ts";

const ref: ScopedThreadRef = { threadId: ThreadId.make("thread-1") };

describe("createEnvironmentThreadDetailAtoms", () => {
  it("says the thread's status as its state changes", () => {
    const state = (status: EnvironmentThreadState["status"], error?: string) =>
      AsyncResult.success<EnvironmentThreadState>({
        status,
        error: Option.fromUndefinedOr(error),
      });
    const sourceAtom = Atom.make<
      AsyncResult.AsyncResult<EnvironmentThreadState, never>
    >(state("cached"));
    const details = createEnvironmentThreadDetailAtoms(() => sourceAtom);
    const registry = AtomRegistry.make();

    expect(registry.get(details.statusAtom(ref))).toBe("cached");
    registry.set(sourceAtom, state("synchronizing"));
    expect(registry.get(details.statusAtom(ref))).toBe("synchronizing");
    registry.set(sourceAtom, state("live", "Stream interrupted."));
    expect(registry.get(details.statusAtom(ref))).toBe("live");
    registry.set(sourceAtom, state("deleted"));
    expect(registry.get(details.statusAtom(ref))).toBe("deleted");
    registry.dispose();
  });
});
