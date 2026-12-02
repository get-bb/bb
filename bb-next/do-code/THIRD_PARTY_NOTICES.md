# Third-party notices

Do Code's backend and its web app are taken from other projects. Each is under the MIT License.
For the backend's sources the text of that license is in [LICENSE](./LICENSE); T3 Code's is
given in full below, with its own copyright line.

## bb-durable

The backend in this repository (`apps/server`, `apps/cli`, `apps/daemon`, `packages/*`,
`plugins/`, `examples/`, `scripts/` and the documents in `docs/`) was copied from bb-durable and
renamed.

MIT License. Copyright (c) 2026 Sawyer Hood.

bb-durable in turn takes parts from the two projects below, and so does this repository.

## durable-computer

The desktop app (`apps/desktop`) was ported from durable-computer's desktop app directly.

MIT License. Copyright (c) 2026 Sawyer Hood.

## bb

MIT License. Copyright (c) 2026 Michael Yong.

## T3 Code

The web app and the packages it is built from were copied from T3 Code
(<https://github.com/pingdotgg/t3code>) at commit `511d20c6f20c2ed6ff787aba068d7d673e2949b9`
(2026-10-12):

- the web app: `apps/web`
- the contracts, the client runtime and the shared code: `packages/contracts` (now
  `packages/shared/src/types`),
  `packages/client-runtime` (now `apps/web/src/model`), `packages/shared`
- the provider packages: `packages/provider-core`, `packages/provider-acp`,
  `packages/provider-acp-registry`, `packages/provider-cursor`, `packages/provider-grok`,
  `packages/provider-muse`, `packages/provider-opencode`, `packages/provider-pi`,
  `packages/provider-testing`, and `packages/effect-acp`, which three of them import
- the source-control packages: `packages/source-control-core`,
  `packages/source-control-azure-devops`, `packages/source-control-bitbucket`,
  `packages/source-control-forgejo`, `packages/source-control-gitcafe`,
  `packages/source-control-github`, `packages/source-control-gitlab`,
  `packages/source-control-testing`
- what the web app's build needs from the rest of that repository: `scripts/lib/public-config.ts`,
  `scripts/lib/third-party-licenses.ts`, `scripts/lib/deviceToolVersions.json`,
  `third-party-licenses.config.json`, `patches/`, `tsconfig.t3.json` (now `tsconfig.web.json`),
  `vite.t3.config.ts` (now `vite.shared.config.ts`) and `native/libghostty-vt/LICENSE` and
  `VERSION`

It has been changed since. The web app lists the licenses of the libraries it bundles on its own licenses page
(`third-party-licenses.json` in its build).

T3 Code's copy carries other people's work inside it, which came along with it:

- **Ghostty's terminal core**, as two compiled files in `apps/web/src/terminal/ghostty/vendor/`
  (`ghostty-vt.wasm`, `ghostty-write-pty.wasm`), built from the commit named in
  `native/libghostty-vt/VERSION`. MIT License, Copyright (c) 2024 Mitchell Hashimoto, Ghostty
  contributors. The text is in `native/libghostty-vt/LICENSE`.
- **Symbols Nerd Font Mono**, the font file in `apps/web/src/terminal/ghostty/fonts/`. MIT
  License, Copyright (c) 2014 Ryan L McIntyre. The text is in the `LICENSE` beside it.
- **Project Nayuki's QR code generator**, in `packages/shared/src/qrCode.ts`. MIT License,
  Copyright (c) Project Nayuki. The notice is at the top of the file.
- **mdast-util-find-and-replace**, adapted in `apps/web/src/vendor/mdast-find-and-replace.ts`.
  MIT License, Copyright (c) Titus Wormer. The notice is at the top of the file.
- **Four sounds from Freesound**, in `apps/web/src/assets/`, each dedicated to the public domain
  under CC0 1.0: `notification-completion.mp3` and `notification-input.mp3` (from Notification
  Sound 1 and 3 by deadrobotmusic), `snap-shot-whoosh.mp3` (from Folder_Whoosh.wav by
  BaggoNotes) and `snap-shot-click.mp3` (from Contarex camera shutter.wav by Tonik1105). Their
  addresses are in `third-party-licenses.config.json`.
- **Brand marks from Simple Icons** (CC0 1.0), drawn in `apps/web/src/components/Icons.tsx`. A
  mark is its owner's trademark whatever the licence of the drawing.

The mark and the icons made from it (`apps/web/public/mark.svg`, `apps/desktop/assets/`) are
placeholders drawn for Do Code.

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
