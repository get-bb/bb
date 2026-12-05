// do-code: where a person's computers are paired and looked after in bb box: Machines' own page,
// opened in the shell.
import { frame, inFrame } from "../../frame";

/**
 * Opens Machines' page in the shell. Null where the workspace has no Machines, or outside the
 * shell's frame.
 */
export function openComputers(): (() => void) | null {
  if (!inFrame()) return null;
  const session = frame();
  const home = session.workspaces.find(
    (workspace) => workspace.id === session.home,
  );
  if (home?.apis["app.bb.machines"] === undefined) return null;
  return () =>
    void session
      .open("machines", "/")
      .catch((failure: unknown) =>
        console.warn("do-code: Machines did not open", failure),
      );
}
