import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const PROJECT_SKILLS_PATH = ".bb/skills";
export const SKILL_FILE = "SKILL.md";
const FILE_LIMIT = 200;
const DEPTH_LIMIT = 6;

export interface FoundSkill {
  name: string;
  description: string;
  path: string;
  files: string[];
}

export function skillHeader(text: string): {
  name: string | null;
  description: string | null;
} {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)?.[1] ?? "";
  const field = (key: string): string | null => {
    const found = new RegExp(`^${key}:[ \\t]*(.*)$`, "mu").exec(block)?.[1];
    if (found === undefined) {
      return null;
    }
    const value = found.trim().replace(/^(["'])(.*)\1$/u, "$2");
    return value.length === 0 ? null : value;
  };
  return { name: field("name"), description: field("description") };
}

async function filesUnder(
  root: string,
  relative: string,
  depth: number,
  into: string[],
): Promise<void> {
  if (depth > DEPTH_LIMIT || into.length >= FILE_LIMIT) {
    return;
  }
  const entries = await readdir(join(root, relative), {
    withFileTypes: true,
  }).catch(() => []);
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (into.length >= FILE_LIMIT) {
      return;
    }
    const path =
      relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      await filesUnder(root, path, depth + 1, into);
    } else if (entry.isFile()) {
      into.push(path);
    }
  }
}

export async function findProjectSkills(
  directory: string,
): Promise<{ root: string; skills: FoundSkill[] }> {
  const root = join(directory, PROJECT_SKILLS_PATH);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const skills: FoundSkill[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (!entry.isDirectory()) {
      continue;
    }
    const path = join(root, entry.name);
    const text = await readFile(join(path, SKILL_FILE), "utf8").catch(
      () => null,
    );
    if (text === null) {
      continue;
    }
    const header = skillHeader(text);
    const files: string[] = [];
    await filesUnder(path, "", 0, files);
    skills.push({
      name: header.name ?? entry.name,
      description: header.description ?? "",
      path,
      files: [SKILL_FILE, ...files.filter((file) => file !== SKILL_FILE)],
    });
  }
  return { root, skills };
}
