# The package

The npm package that holds the platform, the shell, Agents, the Agents UI and Do Code, started
with one command. Its name, which is also the command's, is the `name` in `package.json`; renaming is
that one change.

- `build.ts` (`pnpm build`) writes `dist/`: each program (the command, the platform, the
  backend supervisor, the Agents backend, Do Code's backend) is one JavaScript file made by
  rolldown with its dependencies inside, so the package has none to install. Files sit where
  they sit in the repository. The one difference from the repository is the backends'
  manifests, which start `src/main.js`. Do Code's page is the built `apps/do-code/dist`.
  `third-party-licenses.txt` lists what is inside, Do Code's page's packages included.
- `src/bin.cjs` is the command. It is plain CommonJS so that any Node can say it needs Node 24;
  then `src/cli.ts`: `--help`, `--version`, the claim on the data folder (one copy per folder),
  the Agents data check (only when the bundled Agents is what will run), then the platform.
- `check.ts` (`pnpm check:package` in `bb-next/`) packs `dist/`, installs the tarball with npm
  in an empty folder outside the repository, and runs `test/` and the Agents UI's two-person
  browser test against it, on the thirty ports from 60 above `BB_NEXT_TEST_PORT` (20960 to
  20989 by default).
- `pnpm pack:package` in `bb-next/` writes `package/bb-next-<version>.tgz`.

Try a tarball: `npx --yes --package=./bb-next-0.1.0.tgz bb-next`.

A service manager (systemd, launchd) should run the installed command,
`node_modules/.bin/bb-next`, not `npx`: `npx` does not pass a stop signal on, so stopping its
own process leaves the server running.
