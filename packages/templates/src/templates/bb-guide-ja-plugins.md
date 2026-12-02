---
kind: instruction
title: bb Guide — Plugins
summary: Command reference for installing, configuring, and running bb plugins, a summary of the bundled plugins, and the plugin authoring loop.
intent: Provide complete plugin management documentation, route each bundled plugin to its own skill, and route plugin authors to the bb-plugin-authoring skill.
editingNotes: Keep flags accurate against the CLI implementation (apps/cli/src/commands/plugin.ts, apps/cli/src/commands/marketplace.ts) and the server plugin service; a CLI test asserts every `bb plugin` and `bb marketplace` subcommand and flag appears in this chapter. Each bundled plugin gets a two-to-three-line summary here; its manual lives in the plugin's own skill. The full authoring reference is the bb-plugin-authoring builtin skill.
---
プラグインコマンド

bb plugin は、サーバーコード、登録されたホスト上で実行されるオプションのエントリ、UI、エージェントのスキルとツール、および `bb` CLI サブコマンドで bb を拡張する TypeScript パッケージです。プラグインは完全信頼コードです。

組み込みプラグイン（`builtin:<name>`）は bb に同梱されており、自動的にインストールされます。公式ストアプラグインはアプリに同梱されており、リクエストに応じてインストールされます。サードパーティのプラグインは、マーケットプレイス、Git、npm、またはローカルパスから取得されます。プラグインの状態は `<bb-data-dir>/plugins/<id>/`（SQLite データベース、シークレット、ログ）の下に存在します。

  bb plugin search <query>       ストアを検索します。同梱の公式プラグインと、登録されているすべてのマーケットプレイスが対象です。ID、名前、説明、カテゴリ、マーケットプレイス、またはタグに一致します。複数のマーケットプレイスに同じ ID とソースのエントリがある場合は 1 行にまとまります。ステータスには、インストール済み、互換性あり、新しい bb が必要、`id in use by <source>` のいずれかが表示されます
  bb plugin install <entry>      公式プラグインを名前でインストールします（docs、memory、tasks、github など）。<entry-id>@<marketplace>、Git リポジトリ URL、ローカルパス、builtin:<name>、git:<url>[@<ref|semver-range>]、npm:<package>[@<version|tag|range>] も指定できます。インストール時は確認を求められます。--yes でスキップします。--subdirectory <path> または --plugin <name> は、複数プラグインを含むリポジトリから 1 つを選択します。--tag-prefix <prefix> は git: の semver 範囲をスコープします。別のパスからインストール済みの ID にローカルパスをインストールすると、その場所へ移動し、設定は保持されます。インストールはサーバージョブとして 1 つずつ実行され、CLI やアプリが切断しても続行します。同じリクエストを繰り返すと、実行中のジョブに合流します。--no-wait はジョブを開始して ID を出力します
  bb plugin install-jobs         キュー待ち、実行中、最近終了したインストールを一覧表示します（ジョブの詳細は --json）
  bb plugin cancel-install <job> インストールをキャンセルします。キュー待ちのジョブは取り消され、実行中のジョブはダウンロードまたはビルドを停止して何もインストールしません。ただし登録がすでに始まっている場合は最後まで完了します
  bb plugin outdated             インストール済みプラグインの互換アップデートを確認します（生の結果は --json）。エンジン範囲によってブロックされた新しいリリースや、保存されたバージョン範囲外のリリースも含みます
  bb plugin update <id> | --all  1 つのプラグイン、または追跡対象のすべてのプラグインに互換アップデートを適用します。確認はインストール時と同じです（--yes でスキップ、非 TTY では --yes がないと拒否）
  bb plugin update <id> --range <range>
                                 プラグインに保存されたバージョン範囲を変更し、その範囲が許容する最新の互換リリースをインストールします。設定、シークレット、スケジュール、データは保持されます
  bb plugin list                 ステータス、サービス、スケジュール、ハンドラーのタイミング、提供している CLI コマンドを表示します。`bb status` は、互換性がない、失敗した、または見つからない有効なプラグインの名前も表示します
  bb plugin source <id> [--json] 要求されたソースと解決されたソース、サブディレクトリ、semver 範囲と解決されたタグ、エンジン範囲、インストール時刻、最近のアクティベーション履歴を表示します
  bb plugin enable|disable <id>  インストール済みプラグインを読み込みまたはアンロードします。切り替えたことのない組み込みプラグインは bb のデフォルトに従い、明示的に選択した内容はリリースをまたいで維持されます。プラグインが起動しない場合、enable は読み込みエラーとともに 1 で終了します
  bb plugin safe-mode [on|off]   セーフモードを表示または変更します。`on` は、有効設定を変えずに、インストールしたすべてのプラグイン（公式ストアのプラグインを含む）を停止します。組み込みプラグインは動作を続けます。`off` はそれらを再起動し、失敗したものがあれば 1 で終了します。停止中のプラグインのインストールと更新は、オフになるまで拒否されます
  bb plugin reload [id]          現在のソースでプラグインを再起動します。起動しないものがあれば 1 で終了します（以前のインスタンスは維持されるか、機能が低下した状態になります）
  bb plugin config <id> [set <key> <value> | unset <key>]
                                 プラグインが宣言した設定を表示または変更します。実行中のプラグインには変更が即座に反映され、設定待ちのプラグインは再試行します
  bb plugin logs <id> [-n N] [-f]  プラグインのログを出力（またはフォロー）します。bb.log の出力に加えて、読み込み、ハンドラー、サービス、ホストワーカーの失敗が含まれます
  bb plugin run <id> [args...]   プラグインコマンドを明示的に実行します（コアコマンドが同じ名前を所有している場合にも使用できます）
  bb plugin token <id> [--rotate]  プラグインのトークン認証済み HTTP ルート用トークンを出力します。--rotate はトークンを置き換えます
  bb plugin remove <id>          プラグインをアンインストールし、設定、シークレット、保存済みファイル、スケジュールを削除します（ローカルパスソースはディスク上に残り、組み込みの削除は記録されます）
  bb plugin prune [--dry-run]    インストール済みプラグインが使用していないキャッシュ済みの git:/npm: プラグインバージョン（以前の bb リリース、ロールバックされた更新、または中断された操作によって残されたもの）と残ったキャッシュディレクトリを削除し、解放された容量を表示します。更新と削除では、置き換えられるものはすでに削除されています。実行中のバージョンやローカルパスソースには一切触れません。コマンドパレットにもあります

  bb marketplace add <source>    https のマニフェスト URL、git:<url>[@<ref>]、または path:<directory> からマーケットプレイスを追加します。追加しても何もインストールされません。git: ソースの場合、--subdirectory <path> は、リポジトリのルートではなくそのディレクトリから marketplace.json を読み取ります
  bb marketplace list            名前、ソース、エントリ数、最終更新、または「無効」を表示します（生の行は --json）
  bb marketplace refresh [name]  1 つまたはすべてのカタログを再読み込みします。プラグインコードのインストール、更新、実行は一切行いません。更新に失敗した場合は最後の有効なカタログを維持し、ゼロ以外で終了します
  bb marketplace remove <name>   マーケットプレイスを忘れます。そこからインストールしたプラグインは直接インストールとして動作を続け、記録されたソースから更新され続けます。bb-official と bb-community は削除できません
  bb marketplace disable <name>  マーケットプレイスをオフにしつつ、一覧には残します。bb はカタログの更新を停止し（ネットワーク要求なし）、検索とインストールの対象からそのプラグインを外します。インストール済みプラグインは動作を続け、記録されたソースから更新されます。bb-community と追加したマーケットプレイスで機能し、bb-official は無効にできません
  bb marketplace enable <name>   無効にしたマーケットプレイスを再び有効にし、カタログを更新します

インストールされたプラグインとその設定は、「設定」→「インストールされたプラグイン」にも表示されます。

プラグイン CLI コマンド

プラグインは 1 つのトップレベル `bb` サブコマンド（`bb github …` など）を登録できます。他のコアコマンドと同様に実行します。衝突ではコアコマンド名が優先され、`bb plugin list` は `bb plugin run <id>` 形式を表示します。エージェントスレッド内では、生成された `plugin-commands` スキルによって、利用可能なすべてのプラグインコマンドがリストされます。ほとんどのプラグインコマンドは `--json` および `--help` を受け入れます。

バンドルされたプラグイン

バンドルされている各プラグインは、そのコマンドと動作を独自のスキルに文書化します。

- プロンプトライブラリ（組み込み、デフォルトで無効）: `bb plugin enable bb--prompt-library` で有効にします。**+ → プロンプト…** を開くか、**Ctrl+R** を押して、プロンプトを検索、プレビュー、スターを付け、挿入します。そのコマンドと動作は、`prompt-library` スキルに文書化されています。
- カスタム指示（組み込み）: [設定] → [カスタム指示] で保存された最大 4,096 文字が、このホスト上のすべてのエージェントタスクに追加されます。`bb instructions get`、`bb instructions set <text...>`、`bb instructions clear`。
- アカウントプーラー（組み込み、デフォルトでオフ）: クォータ対応フェイルオーバーを使用して、bb サーバーの背後にクロードアカウントと Codex アカウントをプールします。`bb plugin enable account-pool` を実行し、次に `bb pool account add`、`bb pool status`、`bb pool routing` を実行します。`account-pool` スキルを参照してください。
- Keep Awake（ビルトイン）: bb の実行中に、選択した macOS および Windows ホストでアイドルスリープを防止します。蓋を閉めてもまだ眠っています。`bb keep-awake status|enable|disable [--json]`、`bb keep-awake hosts all`、または `bb keep-awake hosts <host-id>...`。
- GitHub Star（組み込み）: 5 回以上のプロンプトの後に GitHub スターを 1 回要求します。`bb plugin disable bb--github-star` は質問を停止します。
- サーバースイッチャー（組み込み、デフォルトでオフ）: bb デスクトップおよびモバイルアプリのサイドバーフッターにあるサーバー項目で、サーバーを切り替えたり、サーバーを追加したり、bb Connect にサインインしたりします。`bb plugin enable bb--server-switcher` が追加します。
- 同時実行制限（組み込み）: 全体およびホストごとの実行スレッドを制限します。`bb concurrency-limit status|global|host`; `concurrency-limit` スキルを参照してください。
- プロバイダーの使用量（組み込み）: サイドバーのフッターパネルに各マシンとアカウントプーラープールのプロバイダーの使用量制限が表示されます。`provider-usage` スキルを参照してください。
- プロバイダーの再試行（組み込み）: プロバイダーの過負荷、サーバーまたは接続エラー、サブスクリプションウィンドウの制限後の自動再試行をキューに入れます。`bb provider-retry status|explain|retry|cancel`; `provider-retry` スキルを参照してください。
- スレッドリスト（組み込み）: サイドバーのレイアウト設定を所有し、すべてのウィンドウに同期されます。`bb thread-list prefs list|get|set|reset`; `thread-list` スキルを参照してください。
- プッシュ通知（組み込み）: スレッドに注意が必要なときに、モバイル、Web、デスクトップのクライアントに通知します。`bb push-notifications status|list|add|remove|test|thread`; `push-notifications` スキルを参照してください。
- シークレット（組み込み）: `bb secret request <NAME...> --write-env <path>` は、エージェントに公開することなく、安全な形式で資格情報を dotenv ファイルに収集します。`secrets` スキルを参照してください。
- インラインプレビュー（組み込み）: フェンスで囲まれた `inline-vis` コードブロック、`::inline-vis{file="demo.html"}` ワークスペース、またはスレッドストレージファイルから、応答内で HTML ページをインラインで表示します。`inline-vis` スキルを参照してください。
- MCP サーバー（組み込み、デフォルトで無効）: `bb plugin enable bb--mcp` を使用すると、ChatGPT、Claude、または別の MCP クライアントがこの bb を制御できます。承認されたアプリは任意の `bb` コマンドを実行できます。`bb mcp status|clients|revoke`; `mcp` スキルを参照してください。
- ストレージと保存（組み込み、デフォルトで無効）: `bb plugin enable bb--storage-retention` で有効にします。サイドバーパネルと `bb storage` コマンドを通じて、スレッド保持ポリシーとマシンストレージのクリーンアップを所有します。`storage-retention` スキルを参照してください。
- 自動化（組み込み）: 定期的またはワンショットのエージェントプロンプトと保存されたサーバースクリプト。`bb automation create|list|show|update|pause|resume|run|runs|delete`; `automations` スキルを参照してください。
- ワークフロー（組み込み、デフォルトではオフ）: ワーカースレッドの耐久性のある JavaScript オーケストレーション。`bb plugin enable workflows` を実行し、次に `bb workflows validate|run|status|history|list|stop` を実行します。`workflows` スキルを参照してください。
- メモリ（公式、`bb plugin install memory`）: 耐久性のあるクロスプロバイダーエージェントメモリ。`bb memory catalog|search|get|add|update|forget|history`; `memory` スキルを参照してください。
- ドキュメント（公式、`bb plugin install docs`）: プル/編集/プッシュループとレビュー可能な提案を備えたドキュメントボールト。`bb docs vaults|list|read|pull|status|push|propose`; `docs` スキルを参照してください。
- タスク（公式、`bb plugin install tasks`）: エージェントの委任を備えたタスクトラッカー。`bb tasks show|list|comment|update|attach`、残りは `bb tasks --help`。`tasks` スキルを参照してください。
- モーダルサンドボックス（公式、`bb plugin install environment-modal-sandbox`）: 再利用可能なモーダルクラウドマシン。`bb modal account inspect`、`bb machine create --provider modal-sandbox`、`bb modal image|sandbox`。`modal-sandboxes` スキルを参照してください。
- Tailscale（公式、`bb plugin install tailscale`）: Tailscale Serve を通じて `https://<machine>.<tailnet>.ts.net` にあるこの bb にアクセスし、ワンクリックで設定し、そのアドレスを `tailscale` マシンアクセスプロバイダーとして提供します。`bb tailscale status|setup|teardown [--json]`; `tailscale` スキルを参照してください。

マルチプラグインリポジトリ

1 つのリポジトリに複数のプラグインを保持でき、それぞれが独自の package.json を持つ通常のプラグインディレクトリです。オプションの `.bb/plugins.json` コレクションマニフェストによりインデックスが作成されます。

  { "$schema": "https://getbb.app/schemas/plugins.schema.json", "schemaVersion": 1, "name": "acme-plugins", "plugins": [ { "name": "sidebar", "source": "./plugins/sidebar" }, { "name": "status", "source": "./apps/status" } ] }

すべてのソースは、「./」で始まるリポジトリ相対ディレクトリです。絶対パス、「..」、リポジトリルート、重複した名前、不明なフィールドは拒否されます。このファイルはインデックスのみです。アイデンティティ、ブランド、エントリポイント、エンジン範囲は各プラグインのマニフェストに残ります。

  bb plugin install git:github.com/acme/repo@main --plugin sidebar
  bb plugin install git:github.com/acme/repo@main --subdirectory plugins/sidebar
  bb plugin install path:/work/repo --plugin sidebar

--subdirectory はコレクションマニフェストなしで動作します。--plugin は .bb/plugins.json から名前を解決します。コレクションマニフェストを含むリポジトリがプラグイン自体ではなく、どちらのフラグも指定されていない場合、インストールは失敗し、エントリ名がリストされます。bb はサブディレクトリを記録するため、古いため、プラグインごとに作業を更新、削除します。

マーケットプレイス

`bb-official` には、アプリにバンドルされているプラ​​グインがリストされています。ローカルカタログを読み取り、ネットワークを使用しません。エントリを単独の名前または修飾名（`bb plugin install docs` または `bb plugin install docs@bb-official`）でインストールします。アプリを更新すると、バンドルされたコピーも更新されます。

`bb-community` は、アプリバンドルの外部に存在するパブリックプラグインをリストします。BB はそれらをレビューしません。bb は起動時および 2 時間ごとに https://getbb.app/marketplace/v2/marketplace.json からそれを読み取ります。BB_MARKETPLACE_URL（起動時に読み取られる）を設定して、URL をオーバーライドします。無効なマニフェストは、最後の有効なカタログを保持します。`bb plugin search` は、bb が匿名テレメトリを通じて測定したインストール数を示しているため、過少カウントされています。サードパーティのマーケットプレイスには何もありません。組み込みは「組み込み」と表示され、過去 30 日間に公開されたインストール数が 25 未満のプラグインは「新規」と表示されます。`bb plugin search --json` は、生の `installs`、`installedByDefault`、および長い形式の `overview` フィールドを返します。`bb marketplace disable bb-community` はそれらのリクエストを停止し、そのプラグインを非表示にします。`bb marketplace enable bb-community` はそれらを取り戻します。

誰でもサードパーティマーケットプレイスをホストできます。

  bb marketplace add https://plugins.acme.dev/marketplace.json
  bb marketplace add git:github.com/acme/bb-marketplace@main
  bb marketplace add git:github.com/acme/agent-plugins@main --subdirectory bb
  bb marketplace add path:/work/acme-marketplace

--subdirectory は `bb plugin install --subdirectory` と同じパス規則に従います。bb は、更新するたびに、marketplace.json とそのディレクトリから関連するアイコンを読み取ります。カタログエントリ内の `source.git.subdir` は、リポジトリルートを基準とした相対的な位置にあります。bb は URL ごとに https アイコンを 1 回ダウンロードするため、変更されたアイコンを新しい URL で公開します。

マニフェスト `name` はマーケットプレイスの ID です。重複しており、予約された `bb-official` および `bb-community` 名は拒否されます。<entry-id>@<marketplace> を使用して特定のマーケットプレイスのエントリをインストールします。

  bb plugin install thread-hover-cards@acme-plugins

ベア ID はすべてのマーケットプレイスにわたって解決されます。1 つの一致がインストールされ、同じソース（正規化された Git URL とサブディレクトリ、または npm パッケージとレジストリ）を持つ複数の一致が、その参照またはバージョン範囲を使用して、最もランクの高いマーケットプレイス（バンドル、次に bb-community、次に名前で残り）からインストールされます。異なるソースとの一致は失敗し、id@marketplace の選択肢がリストされます。これらの同じソースのリストのいずれかからインストールされたプラグインは、それらすべてにインストールされているものとしてカウントされ、ストアには、どのマーケットプレイスからインストールするかの選択機能を備えた 1 つのリストが表示されます。他のソースフォームはカタログ解決をバイパスします。bb コミュニティまたはサードパーティマーケットプレイスからインストールする前に、bb はマーケットプレイス、エントリの作成者、および正確なリリースタグやコミット範囲を含む真のソースを表示します。`--yes` は解決策ではなくプロンプトをスキップし、リストまたは解決されたコミットが確認後に変更された場合、インストールは拒否されます。設定→プラグインマーケットプレイスでも同じリストを管理します。マーケットプレイスを公開するには、bb-plugin-authoring スキルを参照してください。

更新と固定

bb は 6 時間ごとに追跡ソースをチェックします。`pluginUpdates` の実験をオンにすると（`bb settings experiment pluginUpdates true`、早期採用者向けにオン）、[設定] → [更新] が開いたときに再度チェックし、[更新] ボタンと [すべて更新] で互換性のある各更新を一覧表示し、engines.bb または Engines.bbPluginSdk によってブロックされた候補をその理由とともに表示し、サイドバーの更新バッジでプラグインの更新数がカウントされます。更新は自動的に適用されることはありません。`bb plugin outdated` はオンデマンドでチェックし、`bb plugin update` は互換性のある候補を適用します。インストールされた管理対象プラグインの再インストールは拒否されます。`bb plugin update`を使用してください。アクティベーションに失敗すると、以前のバージョンが復元され、失敗が表示されたままになります。

正確な npm バージョン、Git タグとコミット、パスソース、バンドルされている公式プラグインが固定されています。npm 範囲、dist-tags、および省略された仕様、省略された Git refs（デフォルトブランチ）、Git ブランチ、および Git semver 範囲は、互換性のある更新を追跡します。固定された git:/npm: ソースを `bb plugin remove` で変更し（設定、シークレット、保存されたファイル、スケジュールを削除します）、新規インストールします。ローカルパスプラグインをその場で編集して `bb plugin reload <id>`、または `bb plugin install path:<new dir>` で移動します。どちらもその構成を維持します。bb は、スレッドのストレージフォルダーを削除するか、bb が管理するワークスペース（ワークツリーなど）を削除する前に、その内部からインストールされているパスプラグインを <dataDir>/plugins/<id>/preserved-source にコピーし、構成を維持したままプラグインをそこに移動します。このようなプラグインには、その旨を示す `sourceNotice` が含まれています。`bb plugin install` および `bb plugin list` はそれを `note:` として出力し、アプリはインストールトーストとプラグインの詳細にそれを表示します。

マネージド git:/npm: は、engines.bb と Engines.bbPluginSdk の不一致、マニフェストとアーティファクトの ID の不一致、バンドルされたプラグインによって予約された ID をインストールします。Git とパスのインストールでは、インストール時にプラグインがビルドされます（git ソースには `git` が必要です。bb には独自の npm が同梱されています）。ビルドに失敗するとインストールは失敗します。npm パッケージは、事前に構築されたアプリとホストのバンドルを出荷する必要があります。

Gitサーバーの範囲

git ソースは、リポジトリのタグを介してリリースを追跡できます。

  bb plugin install git:github.com/acme/repo@^1.2.0
  bb plugin install git:github.com/acme/repo@semver:^1.2.0
  bb plugin install git:github.com/acme/repo@^1.2.0 --tag-prefix notes/

bb は [<tag-prefix>]vX.Y.Z という名前のタグを保持し、範囲が許可する最大のタグをインストールします。範囲に名前が付けられていない限り、プレリリースは除外されます。--tag-prefix がない場合、タグはリポジトリ全体に適用されます（v1.2.3）。これにより、プラグインのバージョンが 1 つ（notes/v1.2.3）になります。

bb は、選択されたタグとそのコミットを記録します。後でそのタグが別のコミットを指す場合、bb はそれを拒否し、両方のコミットに名前を付けます。プラグインを削除して再インストールし、新しいコミットを受け入れます。

保存範囲外のリリース

bb はインストール時にプラグインの範囲を保存し、その範囲内のみを更新します。0.x では、キャレット範囲はパッチのみを許可します（`^0.2.0` は 0.3.0 より前で停止します）。各更新チェックでは、git semver および npm 範囲ソースについて、その範囲外の 1 つの新しいリリースも報告されます。マーケットプレイスからインストールされたプラグインは、そのエントリの現在の範囲が認めるリリースのみが提供され、その範囲が提案されます。マーケットプレイスにプラグインがリストされなくなった場合、何も提供されません。削除または無効化されたマーケットプレイスのプラグインには、代わりに最新の安定リリースが提供されます。他のプラグインは、`^<version>` で最新の安定リリースが提供されます。ピン留めされたソースは提供されることはなく、--range は選択したリリースを引き続き受け入れます。`bb plugin outdated` は、リリース、提案された範囲、壊れる可能性があるかどうか（0.x では新しいメジャーか新しいマイナー）、およびそれを取得するコマンドを出力します。

  bb plugin update theme-toggle --range '^0.3.0'

bb はこれらを単独で適用することはありません。`bb plugin update --all` と Update はすべてスキップします。--range を使用すると、bb はチェックしたリリースを確認し、それ以降に変更されたリリース、新しいものがない範囲、またはダウングレードを拒否します。エンジンのチェックと、更新と同じスナップショットとロールバックが維持されます。アクティベーションが失敗すると、以前のリリースと範囲が復元されます。プラグインの詳細とインストールされているリストには、両方の範囲に名前を付けるレビューアクションが表示されます。

範囲（`^1.2.0`、`1.x`、`>=1 <2`）として読み取るベア仕様は、そのリテラル名を持つブランチまたはタグがない場合にのみタグを解決します。実行すると、インストールは失敗し、`@semver:<range>` または `@ref:<name>` を選択するよう求められます。`v1` や `v1.2.3` などのベアバ​​ージョンタグは常にリテラルタグです。

プラグインのオーサリング

  bb plugin new <name>           ./bb-plugin-<name> を雛形から作成し（バックエンド、サイドバーページ、`bb <name>` コマンド、スキル）、npm 依存関係をインストールします。サーバーは不要です
  bb plugin install .            現在のディレクトリをその場で登録します
  bb plugin dev [path]           ソースを監視し、保存のたびに再ビルドして、インストール済みプラグインをリロードします
  bb plugin build [path]         プラグインを dist/ にコンパイルします。サーバーは不要です
  bb plugin types [path] [--check]  プラグインの SDK と shimmed-package の型ピンをこの bb に同期します。エントリが独自の SDK インストールを必要とする場合は、SDK を dependencies に残してください。--check は古いピンと誤った依存関係フィールドを報告します
  bb plugin migrate [path] [--yes]  types/ を同梱しているプラグインを @get-bb/plugin-sdk npm パッケージに移行します
  bb plugin publish --check [dir] [--source github|npm] [--offline] [--json]
                                 プラグインが公開マーケットプレイスの掲載ルールに適合するか確認し、掲載に必要な正確な手順を出力します。push、タグ付け、公開は一切行いません。エラー時は 1 で終了します。--offline はライブカタログ、GitHub、npm の参照をスキップします

bb-community へのリスト登録はセルフサービスです。プルリクエストはありません。`bbMarketplace`（カテゴリ、推奨。セカンダリカテゴリとスクリーンショット、オプション）と PLUGIN_OVERVIEW.md を入力し、`bb plugin publish --check` を実行します。その後、パブリック GitHub リポジトリに `bb-plugin` トピックを与え、semver タグ（`vX.Y.Z`、または .bb/plugins.json にリストされているサブディレクトリ内のプラグインの場合は `<dir>/vX.Y.Z`）をプッシュします。`v` は必須です）、または `bb-plugin` を package.json `keywords` に保持して `npm publish` を実行します。クローラーはデフォルトのブランチではなく最新のリリースを読み取り、リストは約 30 分以内に表示されます。すでにカタログにあるプラグインのリリースは、同じ方法でそのリストを更新します。チェックで出力されるのと同じ理由コードを含むソースごとの結果は、https://getbb.app/marketplace/index/v1/report.json にあります。

完全なオーサリングリファレンス（マニフェスト、すべての API サーフェス、ビルドとリリース、テスト、リストの取得）は、組み込みの `bb-plugin-authoring` スキルです。チェックアウトでは、plugins/bb-guide/skills/bb-plugin-authoring/ の下にあります。`plugins/` はバンドルされているすべてのプラグインを保持し、`examples/plugins/` は参照プラグインを保持します。

## プラグイン RPC を検査する

`bb plugin rpc list [plugin-id] [--method <exact-name>] [--json]` は、実行中のプラグインから検出可能なメソッドをリストします。オプションで 1 つのプラグインに制限されます。`bb plugin rpc inspect <plugin-id> [method] [--json]` は、登録とメソッドの説明に加えて、入力/出力 JSON スキーマをダンプします。関連するスキーマをコンシューマにコピーし、既存のプラグイン RPC エンドポイントを呼び出します。Discovery はオプトイン広告であり、アクセス制御ではありません。メソッド名には、`provider-usage.v1.listResources` などのバージョンが含まれる場合があります。

`bb plugin rpc call <plugin-id> <method> [--input-file <json-path>] [--json]` は、サーバー側のスキーマ検証を使用してメソッドを呼び出します。入力ファイルを省略すると、JSON null が送信されます。入力ファイルでは、コマンド引数に機密性の高い値を入れないようにする必要があります。ハンドラーの拒否はコードとメッセージを出力し、ゼロ以外の値で終了します：`forbidden`（403）、`not_found`（404）、`conflict`（409）、または `invalid`（422）。

### バックグラウンド更新

`bb plugin update <id> --yes` はサーバージョブを開始し、ポーリングによって待機するため、アクティブ化の安定性チェックでは 1 つの HTTP リクエストがオープンのままになります。すぐに戻るには `--no-wait` を追加します。自動ロールバックを含む進行状況と結果については、`bb plugin update-jobs [job-id] --json` を使用してください。キューに入れられた/実行中の更新は、CLI またはアプリが切断された後も続行されます。完了したジョブは 10 分間残ります。ジョブはサーバーを再起動すると存続しません。実行中のアップデートはアクティベーションの途中でキャンセルできません。

SDK: `plugins.applyUpdate({ pluginId })` は待機します。`plugins.experimental_startUpdate({ pluginId })` はジョブを返します。`plugins.experimental_updateJobs.list()` または `.get({ jobId })` で検査します。生の HTTP 呼び出し元は `Prefer: respond-async` でオプトインします。従来の呼び出し元は引き続き完了した結果を受け取ります。
