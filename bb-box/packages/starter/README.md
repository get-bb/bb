# The starter

What an agent with only Node and a shell starts from when it is asked to write an app for a bb
box workspace and deploy it (docs/installing-apps.md, step 2).

| Here             | What it is                                                                         |
| ---------------- | ---------------------------------------------------------------------------------- |
| `app/`           | The starter app: Notes, a plain JavaScript backend on SQLite and a plain HTML page |
| `kit/bb-box.css` | bb box's look for a page without React: light, dark and phone                      |
| `kit/bb-box.js`  | The small helpers such a page wants: `el`, `when`, `ask`, `busy`, `isSend`         |
| `guide.md`       | The guide, which the platform serves with the box's addresses filled in            |
| `build.ts`       | Builds `dist/`; `pnpm build` runs it                                               |
| `pack.ts`        | Packs a folder as a `.tgz`, the same bytes every time                              |

`dist/`, after `pnpm build`:

| File                      | What it is                                                                    |
| ------------------------- | ----------------------------------------------------------------------------- |
| `kit/app-kit.js`          | app-kit for a backend: one file, `ws` inside, run by `node` with no install   |
| `kit/app-kit-frontend.js` | app-kit for a page: one browser module, no bundler                            |
| `kit/bb-box.css`          | as above                                                                      |
| `kit/bb-box.js`           | as above                                                                      |
| `kit/inter.woff2`         | Inter, the shell's face, for `bb-box.css` (`kit/inter-license.txt` its terms) |
| `starter/`                | `app/` with the kit in `vendor/` and `public/vendor/`: a working app as it is |
| `starter.tgz`             | `starter/` packed, as an install takes it                                     |
| `guide.md`                | as above                                                                      |

The npm package holds `dist/` at the same path (`package/build.ts`), so the platform finds these
files at `packages/starter/dist/` from its root in a checkout and in the package alike.

The kit files are app-kit's own source (`packages/app-kit`), bundled by rolldown as the package's
programs are. A plain JavaScript backend reads its `api.json` with app-kit's `apiOf`.

`pnpm test` here: the starter, copied (and unpacked from `starter.tgz`) into an empty folder
outside the repository, runs under the platform from `BB_BOX_APPS`; its operations answer
through the router with its own rules (only the author edits, the author or the owner deletes),
each change arrives on its topic, its data outlives its backend and a new version, a renamed copy
runs beside it, two people use its page in the shell's frame with the keyboard, its other states
show, and the guide's commands work. `BB_BOX_ENGINES=chromium,firefox,webkit` for all three.

`node test/shots.ts <folder>` draws its pictures (`starter-*.png`): each state in light, dark
and at a phone's width, Settings beside them, and the kit's other pieces.
