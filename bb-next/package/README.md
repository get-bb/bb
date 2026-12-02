# The package

The npm package that holds the platform, the shell, Agents and the Agents UI, started with one
command. Its name, which is also the command's, is the `name` in `package.json`; renaming is
that one change.

- `build.ts` (`pnpm build`) writes `dist/`: each program (the command, the platform, the
  backend supervisor, the Agents backend) is one JavaScript file made by rolldown with its
  dependencies inside, so the package has none to install. Files sit where they sit in the
  repository. The one difference from the repository is the Agents manifest, which starts
  `src/main.js`. `third-party-licenses.txt` lists what is inside.
- `src/bin.cjs` is the command. It is plain CommonJS so that any Node can say it needs Node 24;
  then `src/cli.ts`: `--help`, `--version`, the Agents data check, then the platform.
- `check.ts` (`pnpm check:package` in `bb-next/`) packs `dist/`, installs the tarball with npm
  in an empty folder outside the repository, and runs `test/` and the Agents UI's two-person
  browser test against it, on ports 20960 to 20989.
- `pnpm pack:package` in `bb-next/` writes `package/bb-next-<version>.tgz`.

Try a tarball: `npx --yes --package=./bb-next-0.1.0.tgz bb-next`.
