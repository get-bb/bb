import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  createEnvironmentProjectAtoms,
  SCRATCH_WORKSPACE_ROOT,
  scratchProject,
} from "./projectEntities.ts";

describe("the server's one workspace", () => {
  it("is known once the thread list has arrived, and keeps its identity", () => {
    const knownAtom = Atom.make(false);
    const projects = createEnvironmentProjectAtoms({
      threadsKnownAtom: knownAtom,
    });
    const registry = AtomRegistry.make();
    try {
      expect(registry.get(projects.projectAtom)).toBeNull();
      registry.set(knownAtom, true);
      const initial = registry.get(projects.projectAtom);
      expect(initial).toEqual(scratchProject(SCRATCH_WORKSPACE_ROOT));
      expect(initial).toMatchObject({
        title: "No project",
        workspaceRoot: "/scratch",
        isScratch: true,
      });
      registry.set(knownAtom, false);
      registry.set(knownAtom, true);
      expect(registry.get(projects.projectAtom)).toBe(initial);
    } finally {
      registry.dispose();
    }
  });
});
