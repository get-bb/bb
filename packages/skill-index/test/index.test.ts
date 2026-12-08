import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { firstPerIdentity, scanSkillFiles } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

it("indexes linked roots, bundles and files once by content while retaining registrations and bounding project links", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-index-"));
  roots.push(root);
  const workspace = path.join(root, "workspace");
  const pool = path.join(root, "pool");
  const skills = path.join(workspace, ".agents", "skills");
  await mkdir(path.join(pool, "review"), { recursive: true });
  await mkdir(skills, { recursive: true });
  const content =
    "---\nname: review\ndescription: Review changes\n---\nUse the checklist.\n";
  const file = path.join(pool, "review", "SKILL.md");
  await writeFile(file, content);
  await symlink(pool, path.join(root, "linked-root"));
  await symlink(pool, path.join(pool, "loop"));
  await symlink(path.join(pool, "review"), path.join(skills, "review"));
  await mkdir(path.join(skills, "file-link"));
  await symlink(file, path.join(skills, "file-link", "SKILL.md"));
  await mkdir(path.join(skills, "copy"));
  await writeFile(path.join(skills, "copy", "SKILL.md"), content);
  const linked = await scanSkillFiles({
    path: path.join(root, "linked-root"),
    shape: "skill-recursive",
    boundaryPath: null,
  });
  expect(linked).toHaveLength(1);
  expect(linked[0]).toMatchObject({
    realPath: await realpath(file),
    linked: true,
  });
  const registrations = await scanSkillFiles({
    path: skills,
    shape: "skill",
    boundaryPath: null,
  });
  expect(registrations).toHaveLength(3);
  expect(
    firstPerIdentity(registrations, (entry) => entry.contentSha256),
  ).toHaveLength(1);
  const project = await scanSkillFiles({
    path: skills,
    shape: "skill-recursive",
    boundaryPath: workspace,
  });
  expect(project.map((entry) => entry.name)).toEqual(["copy"]);
  await mkdir(path.join(workspace, ".claude", "commands"), { recursive: true });
  await symlink(
    path.join(skills, "copy", "SKILL.md"),
    path.join(workspace, ".claude", "commands", "review.md"),
  );
  await symlink(file, path.join(workspace, ".claude", "commands", "escape.md"));
  const commands = await scanSkillFiles({
    path: path.join(workspace, ".claude", "commands"),
    shape: "command",
    boundaryPath: workspace,
  });
  expect(commands.map((entry) => entry.name)).toEqual(["review"]);
});

it("does not charge supporting files to the entry budget", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-index-"));
  roots.push(root);
  const assets = path.join(root, "alpha", "assets");
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(root, "alpha", "SKILL.md"), "alpha");
  await Promise.all(
    Array.from({ length: 1_005 }, (_, index) =>
      writeFile(path.join(assets, `asset-${index}.txt`), ""),
    ),
  );
  await mkdir(path.join(root, "alpha", "nested", "inner"), { recursive: true });
  await writeFile(path.join(root, "alpha", "nested", "inner", "SKILL.md"), "");
  await mkdir(path.join(root, "beta"));
  await writeFile(path.join(root, "beta", "SKILL.md"), "beta");
  const names = async (shape: "skill" | "skill-recursive") =>
    (await scanSkillFiles({ path: root, shape, boundaryPath: null })).map(
      (skill) => skill.name,
    );
  expect(await names("skill")).toEqual(["alpha", "beta"]);
  expect(await names("skill-recursive")).toEqual(["alpha", "inner", "beta"]);
});

it("walks a many-skill tree depth first in name order, keeping the first path to a shared folder", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "skill-index-"));
  roots.push(root);
  const expected: string[] = [];
  for (let group = 0; group < 6; group += 1) {
    for (let skill = 0; skill < 8; skill += 1) {
      const name = `skill-${group}-${skill}`;
      const inner = `inner-${group}-${skill}`;
      const directory = path.join(root, `group-${group}`, name);
      await mkdir(path.join(directory, "nested", inner), { recursive: true });
      await writeFile(path.join(directory, "SKILL.md"), name);
      await writeFile(path.join(directory, "nested", inner, "SKILL.md"), inner);
      expected.push(name, inner);
    }
  }
  await symlink(path.join(root, "group-5"), path.join(root, "a-link"));

  const found = await scanSkillFiles({
    path: root,
    shape: "skill-recursive",
    boundaryPath: null,
  });

  expect(found.map((skill) => skill.name)).toEqual([
    ...expected.slice(-16),
    ...expected.slice(0, -16),
  ]);
  expect(
    found
      .filter((skill) => skill.name.endsWith("-5-0"))
      .map((skill) => [path.relative(root, skill.filePath), skill.linked]),
  ).toEqual([
    [path.join("a-link", "skill-5-0", "SKILL.md"), true],
    [path.join("a-link", "skill-5-0", "nested", "inner-5-0", "SKILL.md"), true],
  ]);
});
