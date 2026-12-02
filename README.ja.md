[English](./README.md) | 日本語

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/user-attachments/assets/e40bda56-54a4-47f8-a417-6bbadf2e5b40">
    <source media="(prefers-color-scheme: light)" srcset="https://github.com/user-attachments/assets/4d9d02fb-c179-449b-a38a-041955143232">
    <img alt="bb" src="https://github.com/user-attachments/assets/4d9d02fb-c179-449b-a38a-041955143232" width="128">
  </picture>
</p>

# bb

[![npm version](https://img.shields.io/npm/v/bb-app.svg)](https://www.npmjs.com/package/bb-app)
[![Join Discord](https://img.shields.io/badge/Discord-Join%20server-5865F2?logo=discord&logoColor=white)](https://discord.gg/kvBU6tJhcJ)

bb は、自らを構築するエージェント型 IDE です。自分自身を制御・カスタマイズ・自動化し、
独自のソフトウェアファクトリーを築くための土台になります。

デスクトップアプリ、Web アプリ、CLI、HTTP API のどのサーフェスも、bb を操作するための
第一級の手段です。作業はスレッドで実行され、ライブで追跡し、いつでも方向修正でき、
別のエージェントへ引き継げます。

> [!NOTE]
> bb は活発に開発中です。コアアーキテクチャは安定していますが、ワークフローと
> 各サーフェスはまだ進化を続けています。

<p align="center">
  <img alt="コードレビューのスレッド、ディスパッチパネル、タスクボードを表示する bb デスクトップアプリ" src="assets/app-screenshot.png" width="800">
</p>

## bb を使う

### デスクトップアプリをダウンロードする

bb を使い始めるにはデスクトップアプリがおすすめです:

**[最新のデスクトップアプリをダウンロード](https://github.com/get-bb/bb/releases/tag/desktop-latest)**

デスクトップアプリは Apple Silicon (arm64) の macOS をサポートしています。Linux x64 の
AppImage と Windows x64 のインストーラーはアルファ版です。問題が発生することが想定されるため、
報告をお願いします。Intel Mac のユーザーは、代わりに `npx` で bb を実行してください。
ネイティブ Windows では [Git for Windows](https://git-scm.com/download/win) が必要です。
bb は Git と環境セットアップスクリプトにこれを使用します。
[WSL2 (Windows Subsystem for Linux)](https://learn.microsoft.com/windows/wsl/install) 内で
bb を実行することもできます。先に WSL2 をインストールし、WSL2（Linux）のシェルから
以下の `npx` コマンドを実行してください。

早期導入者は、安定版のデスクトップアプリと併用して
**[bb Nightly](https://github.com/get-bb/bb/releases/tag/desktop-nightly)** をインストールできます。
Nightly は別のアプリケーション ID、黄色のアイコン、自動更新フィードを持ちます。

### または npx でどこでも実行する

```bash
npx bb-app@latest
```

その後 `http://localhost:38886` を開きます。

`bb` CLI を使って bb の外部から bb を操作するには、**設定 → 一般 →
コマンドライン** を開き、**インストール** を選択します。
[PATH 上の bb コマンド](./docs/configuration.md#the-bb-command-on-path) を参照してください。

最新の自動ビルドを実行する場合は次のとおりです:

```bash
npx bb-app@nightly
```

npm 12 以降は、依存関係のインストールスクリプトをデフォルトでブロックします。bb は
ネイティブアドオンのビルドにこれらのスクリプトを必要とします。npm のバージョンが 12 以降の
場合は、インストール時にスクリプトを許可してください:

```bash
npx --allow-scripts=better-sqlite3,node-pty,@parcel/watcher bb-app@latest
```

または、すべてのグローバルインストールに一度だけポリシーを設定します:

```bash
npm config set allow-scripts=better-sqlite3,node-pty,@parcel/watcher --location=user
```

bb は、すでに認証済みのプロバイダー CLI を使用します。

インストール要件、プロバイダーのセットアップ、設定、パッケージ中心のドキュメントについては、
まず [`packages/bb-app`](./packages/bb-app/README.md) を参照してください。

### テレメトリー

本番実行（デスクトップアプリ、`npx bb-app`、`pnpm start` のチェックアウト）は、採用状況を
把握するために匿名の利用テレメトリー（アプリ起動、スレッド作成数、ユーザーメッセージ数、
プラグインインストール）を送信します。各イベントには、アプリのバージョン、bb の
インストール方法（デスクトップ、npm、ソースチェックアウト）、OS リリース、CPU アーキテクチャ、
Node のバージョンが含まれます。ソースチェックアウトは、`origin` が `github.com/get-bb/bb`、
別のリポジトリ、または利用不可のいずれを指すかを報告します。テレメトリーに Git のコミット
ハッシュやリモート URL が含まれることはありません。識別子はデータディレクトリに保存される
インストールごとのランダムな ID で、ユーザー、ホスト、プロジェクト、ワークスペース、
メッセージ内容が付与されることはありません。プラグインインストールイベントは公開プラグイン
（バンドル済みプラグインと `bb-community` マーケットプレイスのエントリ）の名前のみを記録します。
ローカルパス、プライベートな git または npm ソース、サードパーティのマーケットプレイスからの
インストールでは名前を報告しません。開発実行（`pnpm dev`、`pnpm start:worktree`）は決して
送信しません。`BB_TELEMETRY=false` で任意の実行のテレメトリーをオプトアウトできます。
[`apps/server/src/services/system/telemetry.ts`](./apps/server/src/services/system/telemetry.ts)
を参照してください。

## 開発

ソースチェックアウトには、Node.js 22.19 以降と pnpm 9.15.0 が `PATH` 上に必要です。
リポジトリのスクリプトと Turbo は `pnpm` を直接呼び出すため、`corepack enable` をせずに
`corepack pnpm` を実行すると、Turbo の「Unable to find package manager binary」エラーに
なります。チェックアウトごとに一度依存関係をインストールします:

```bash
corepack enable
pnpm install
```

bb 自体を開発するときは、開発ループを使用します:

```bash
pnpm dev
```

Vite アプリが起動し、API と WebSocket のトラフィックが別の開発サーバーにプロキシされます。
起動時に実際のポートが出力されます。各チェックアウトには
`~/.bb-dev/<checkout-instance>/` 配下のデータディレクトリと、チェックアウトパスから
導出された決定的な高位ポートが割り当てられます。チェックアウトインスタンス ID は、
ホームディレクトリからの相対パスをサニタイズしたものに短いハッシュサフィックスを付けた
ものです。別々のワークツリーは、パッケージ版の `npx bb-app@latest` インスタンスと
並行して実行できます。

本番データやポートに切り替えずに、本番バンドルと配信パスをテストするには次を使用します:

```bash
pnpm start:worktree
```

これは `pnpm start` と同じ最適化されたフロントエンドとランタイム成果物をビルドし、
チェックアウト固有の開発サーバーポートで BB サーバーからアプリを配信します。
通常のチェックアウト固有の開発データディレクトリとホストデーモンポートはそのままです。
このモードには Vite 開発サーバーやホットリロードはありません。ソースを変更したら
コマンドを再実行してください。`pnpm dev` と同様、ワークツリー起動はテレメトリーを
送信しません。

Electron のデスクトップシェルを使うには、`pnpm dev` を実行したまま、2 つ目のターミナルで
デスクトップパッケージを起動します:

```bash
pnpm exec turbo run dev --filter=@bb/desktop
```

デスクトップシェルは、このチェックアウトで実行中の開発アプリに接続します。
各コマンドはそのターミナルで Ctrl-C を押して停止します。

Tailscale 経由で別のマシンから開発アプリを使用するには、Tailscale のブラウザオリジンを
設定して起動します:

```bash
BB_APP_URL=https://<machine>.<tailnet>.ts.net pnpm dev
```

出力されたアプリのポートを確認し、別のターミナルでループバックの Vite リスナーを
公開します:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:<app-port>
```

その後 `https://<machine>.<tailnet>.ts.net` を開きます。ソース開発では Vite アプリと
メインサーバーの両方がデフォルトでループバックにバインドされます。Vite は引き続き
API と WebSocket のトラフィックをプロキシします。

代わりに `http://<tailscale-ip>:<app-port>` で直接アクセスするには次を実行します:

```bash
pnpm dev:remote
```

これは Vite アプリとメインサーバーをすべての IPv4 インターフェースにバインドします。
リアルタイム更新のために、リモートブラウザーが出力されたアプリとサーバーの両方のポートに
到達できる必要があります。サーバー API は認証なしでコマンド実行とファイル読み取りを許可する
ため、信頼できるネットワーク境界の内側でのみ使用し、LAN が信頼できない場合はホストの
ファイアウォールでポートを Tailscale トラフィックに制限してください。

本番形式のワークツリーサーバーに別のマシンから直接アクセスするには次を実行します:

```bash
pnpm start:worktree-remote
```

これは `pnpm start:worktree` と同じチェックアウト固有のデータディレクトリとポートを使用しますが、
単一のサーバーリスナーをすべての IPv4 インターフェースにバインドします。サーバー API は
認証なしでコマンド実行とファイル読み取りを許可するため、信頼できるネットワーク境界の内側でのみ
使用し、LAN が信頼できない場合はホストのファイアウォールでポートを Tailscale トラフィックに
制限してください。

別のマシンからコンポーネントの storybook を使用するには次を実行します:

```bash
pnpm storybook
```

Ladle はすべてのインターフェースにバインドし、HMR WebSocket を `localhost` ではなく
ブラウザーの現在のホストを使うように設定します。信頼できないネットワークで
`pnpm storybook` を実行しないでください。

開発時の挙動は意図的に分かれています:

- アプリは自身をホットリロードする
- サーバーはホットリロードしない
- ホストデーモンはホットリロードしない

サーバーとホストデーモンに最新のビルド出力を取り込ませたいときは次を使用します:

```bash
pnpm dev:restart
pnpm dev:restart-server
pnpm dev:restart-host-daemon
```

これらは先に再ビルドし、対象のステートフルなサービスのみを再起動します。

ソースチェックアウトから本番モードのビルドを実行するには次を実行します:

```bash
pnpm start
```

これはアプリ、サーバー、ホストデーモンのランタイム成果物のみをビルドし、それらの
ワークスペース出力に対してランチャーを直接実行します。公開された `npx bb-app@latest`
パッケージのレイアウトを検証するときは、`bb-app` の tarball スモークタスクを使用します。

```bash
pnpm bb --help            # ビルド済み CLI（デフォルト/本番インスタンス向け）
pnpm reset                # 本番状態をクリア

pnpm bb:dev --help        # ソース CLI（このチェックアウトの開発インスタンス向け）
pnpm reset:dev            # このチェックアウトの開発状態をクリア

pnpm reset:all            # 本番と開発の両方の状態をクリア
```

これらの reset コマンドは、何かを削除する前に確認を求めます。

## リポジトリ概要

モノレポのパッケージとアプリのマップについては
[リポジトリ概要](docs/repository-overview.md) を参照してください。

## システム概要

ランタイムアーキテクチャ、データモデル、コンポーネント境界については
[システム概要](docs/system-overview.md) を参照してください。

## さらに読む

- [ビジョン](docs/VISION.md)
- [プラットフォームサポート](docs/platform-support.md)
- [設定](docs/configuration.md)
- [複数のデバイスで bb を使う](docs/multiple-devices.md)
- [ワークツリーとセットアップスクリプト](docs/worktrees.md)

## コントリビューション

コントリビューションのガイドラインについては [CONTRIBUTING.md](CONTRIBUTING.md) を
参照してください。

## トラブルシューティング

### `Could not locate the bindings file`

bb は `better-sqlite3` や `@parcel/watcher` などのネイティブアドオンを使用します。
npm はパッケージのインストールスクリプトでこれらのバイナリをダウンロードまたはビルドします。
npm がインストールスクリプトを実行しない場合、バイナリが存在しません。その場合 bb は
起動時に次のエラーで停止します:

```
Error: Could not locate the bindings file. Tried:
 → .../node_modules/better-sqlite3/build/better_sqlite3.node
```

通常の原因は 2 つあります。

1 つ目の原因は npm 12 以降です。npm 12 以降、npm は依存関係のインストールスクリプトを
デフォルトでブロックし、
`npm warn install-scripts N packages had install scripts blocked` と表示します。
この 1 回のコマンドでインストールスクリプトを実行できるよう、bb のネイティブアドオンを
`--allow-scripts` に指定します:

```bash
npx --allow-scripts=better-sqlite3,node-pty,@parcel/watcher bb-app@latest
```

同じ設定で恒久的にインストールするには次を使用します:

```bash
npm install -g --allow-scripts=better-sqlite3,node-pty,@parcel/watcher bb-app
bb-app
```

このマシンのすべてのグローバルインストールで許可するには、
`npm config set allow-scripts=better-sqlite3,node-pty,@parcel/watcher --location=user`
を実行します。npm 10 と 11 はこのフラグを受け入れるか無視するため、サポート対象のすべての
Node で安全です。

2 つ目の原因は `~/.npmrc` の `ignore-scripts=true` です。この 1 回のコマンドで
インストールスクリプトを実行できるよう、`npm_config_ignore_scripts` 環境変数を設定します:

```bash
npm_config_ignore_scripts=false npx bb-app@latest
```

同じ設定で恒久的にインストールするには次を使用します:

```bash
npm_config_ignore_scripts=false npm install -g bb-app
bb-app
```

この環境変数はその 1 回のコマンドにのみ適用されます。セキュリティのために
`~/.npmrc` の `ignore-scripts=true` はそのままにしておいてください。

同じエラーには他の原因もあります。インストール後に Node.js のメジャーバージョンが
変わると発生します。別のオペレーティングシステム、CPU アーキテクチャ、libc バリアントの
`node_modules` をコピーした場合にも発生します。復旧するには、パッケージを再インストールするか、
`npm rebuild better-sqlite3` を実行してください。

## 謝辞

<a href="https://blacksmith.sh"><img src="assets/blacksmith-ci.png" alt="Blacksmith による CI" width="400"></a>
