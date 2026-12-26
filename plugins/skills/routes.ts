export const PANEL_PATH = "library";
export const MY_SKILLS = "my-skills";

export type SkillsPage =
  | {
      kind: "browse" | "library" | "loading" | "no-marketplace" | "not-found";
    }
  | { kind: "registry" | "skill"; id: string };

export function parseSkillsPage(subPath: string): SkillsPage {
  if (subPath === "" || subPath === "registry") return { kind: "browse" };
  if (subPath === MY_SKILLS) return { kind: "library" };
  const slash = subPath.indexOf("/");
  if (slash < 1 || slash === subPath.length - 1) return { kind: "not-found" };
  const kind = subPath.slice(0, slash);
  if (kind !== "registry" && kind !== "skill") return { kind: "not-found" };
  try {
    return { kind, id: decodeURIComponent(subPath.slice(slash + 1)) };
  } catch {
    return { kind: "not-found" };
  }
}
