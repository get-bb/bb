import { execFileSync } from "node:child_process";

const base = process.argv[2];
let required = true;
if (base) {
  try {
    const paths = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).split("\0");
    // bb-box/ installs from its own lockfile, in its own workflow.
    required = paths.some(
      (path) =>
        !path.startsWith("bb-box/") &&
        /(?:^|\/)package\.json$|(?:^|\/)\.npmrc$|^pnpm-(?:lock|workspace)\.yaml$|^\.pnpmfile\.cjs$|^patches\//u.test(
          path,
        ),
    );
  } catch {
    required = true;
  }
}
process.stdout.write(`${required}\n`);
