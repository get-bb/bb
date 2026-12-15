import type { AutomationChange } from "./contract.js";
export type Changes = { changed: (event: AutomationChange) => void };
type Kind = AutomationChange["kind"];

export function publishAutomationChange(
  owner: Changes,
  projectId: string,
  kinds: Kind | Kind[],
): void {
  for (const kind of Array.isArray(kinds) ? kinds : [kinds]) {
    owner.changed({ projectId, kind });
  }
}
