# The package

The npm package that holds the platform, the shell and Machines, started with one command. Its name, which is also the command's, is the `name` in `package.json`; renaming is
that one change.

- `build.ts` (`pnpm build`) writes `dist/`: each program (the command, the platform, the
  backend supervisor, Machines' backend) is one JavaScript file made by
  rolldown with its dependencies inside, so the package has none to install. Files sit where
  they sit in the repository. The one difference from the repository is the backend's
  manifest, which starts `src/main.js`. Machines' page is the built `apps/machines/dist`.
  `third-party-licenses.txt` lists the server bundles' licenses. The built pages also include their own notices.
- `src/README.md` is the package's README, for whoever installs it: how to start it, the data
  folder, ports, and the settings for reaching it through a proxy. Keep it to what a person
  running it needs.
- `src/bin.cjs` is the command. It is plain CommonJS so that any Node can say it needs Node 24;
  then `src/cli.ts`: `--help`, `--version`, the claim on the data folder (one copy per folder),
  then the platform.
- `check.ts` (`pnpm check:package` in `bb-box/`) packs `dist/`, installs the tarball with npm
  in an empty folder outside the repository, and runs `test/` against it (the command, and the
  two-person scenario on Machines in each browser `BB_BOX_ENGINES` names, all three by default, `test/scenario.test.ts`), on the thirty ports from 60 above `BB_BOX_TEST_PORT` (20960 to
  20989 by default).
- `pnpm pack:package` in `bb-box/` writes `package/bb-box-<version>.tgz`.

Try a tarball: `npx --yes --package=./bb-box-0.1.0.tgz bb-box`.

A service manager (systemd, launchd) should run the installed command,
`node_modules/.bin/bb-box`, not `npx`: `npx` does not pass a stop signal on, so stopping its
own process leaves the server running.
