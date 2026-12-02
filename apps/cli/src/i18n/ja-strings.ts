export const jaStrings: Readonly<Record<string, string>> = {
  "Acquire exclusive, expiring control of selected tabs":
    "選択したタブの排他的で期限付きのコントロールを取得する",
  "Action: install or update": "アクション：インストールまたは更新",
  "Add a marketplace from an https manifest URL, git:<url>[@<ref>], or path:<directory> (validates and caches the catalog; installs nothing)":
    "httpsマニフェストURL、git:<url>[@<ref>]、またはpath:<directory>からマーケットプレイスを追加する（カタログを検証してキャッシュする。何もインストールしない）",
  "Add a source to a project": "プロジェクトにソースを追加する",
  "Add an existing folder that every thread of the project can read and write":
    "プロジェクトのすべてのスレッドが読み書きできる既存のフォルダーを追加する。",
  "Add local-network (listens on this computer's LAN addresses) or direct with your own URL":
    "ローカルネットワーク（このコンピューターのLANアドレスで待ち受け）または独自URLによる直接接続を追加する",
  "Address machines and apps use to reach the new server (direct-address setups)":
    "マシンとアプリが新しいサーバーへの接続に使用するアドレス（直接アドレス構成）",
  "After inspection, acknowledge interrupted hooks and retry failed cleanup (Linux and macOS; same-user cwd and mapped-file guard; inspect other users separately)":
    "確認後、中断されたフックを承認し、失敗したクリーンアップを再試行する（LinuxとmacOS。同じユーザーのcwdとマップ済みファイルを保護。他のユーザーは別途確認する）",
  "Alias for --machine": "--machineのエイリアス",
  "Answer a plugin form (a plugin's request or a provider's plugin-defined request) with a JSON value":
    "プラグインフォーム（プラグインのリクエスト、またはプロバイダーのプラグイン定義リクエスト）にJSON値で回答する",
  "Answer a user-question interaction":
    "ユーザーへの質問インタラクションに回答する",
  "Approve a command, file-change, or plan interaction for this turn":
    "このターンのコマンド、ファイル変更、またはプランインタラクションを承認する",
  "Archive a thread": "スレッドをアーカイブする",
  "Archive every active thread in an environment":
    "環境内のすべてのアクティブなスレッドをアーカイブする",
  "Archive/delete this thread with its lifecycle owner":
    "このスレッドをライフサイクル所有者とともにアーカイブ/削除する",
  "Ask the provider to clear the thread's Goal":
    "プロバイダーにスレッドの目標をクリアするよう依頼する",
  "Ask the provider to exit the active Plan mode":
    "プロバイダーにアクティブなプランモードを終了するよう依頼する。",
  "At most this many rows, oldest first (default 200)":
    "最大でこの数の行、最も古いものから順（デフォルトは200）",
  "At most this many threads (default 200)":
    "最大でこの数のスレッド（デフォルトは200）",
  "Attach after creating": "作成後に添付する",
  "Attach to a running terminal session":
    "実行中のターミナルセッションに接続する",
  "Audio MIME type": "音声のMIMEタイプ",
  "Base branch or ref; a named branch uses origin/<name> unless local has commits it lacks (use refs/heads/<name> to force local)":
    "ベースブランチまたは参照。名前付きブランチは、ローカルに不足しているコミットがない限り、origin/<name>を使用します（ローカルを強制するにはrefs/heads/<name>を使用します）",
  "Bound each output poll to N bytes": "各出力ポーリングをNバイトに制限する",
  "Bound each output poll to N chunks":
    "各出力ポーリングをN個のチャンクに制限する",
  "Bound output to the latest N bytes": "最新のNバイトに制限された出力",
  "Bound output to the latest N chunks": "最新のN個のチャンクに制限された出力",
  "Branch-name filter": "ブランチ名フィルター",
  "Browser host ID": "ブラウザのホストID",
  "Bypass the latest-version cache": "最新バージョンのキャッシュをバイパスする",
  "Call a plugin RPC method with server-side schema validation":
    "サーバー側のスキーマ検証を使用してプラグインRPCメソッドを呼び出す",
  "Cancel a plugin install. A queued install is dropped; a running install stops its current download or build and leaves nothing installed, unless it has already started registering the plugin, in which case it finishes":
    "プラグインのインストールをキャンセルする。キュー内のインストールは破棄される。実行中のインストールでは、現在のダウンロードまたはビルドが停止され、プラグインの登録がすでに開始されている場合を除き、何もインストールされない。登録が開始済みの場合は最後まで実行される。",
  "Cancel the server move before the switch starts, or abandon a move that needs recovery":
    "切り替えが開始される前にサーバーの移動をキャンセルするか、回復が必要な移動を中止する。",
  "Change one plugin's saved version range and install the newest compatible release it admits; bb refuses ranges that would downgrade":
    "1つのプラグインの保存されたバージョン範囲を変更し、その範囲で許可される最新の互換リリースをインストールする。ダウングレードになる範囲は拒否される",
  "Change when it sends: an ISO 8601 timestamp (2026-08-25T09:00) or a duration from now (30s, 10m, 2h, 7d); the message text is optional":
    "送信日時を変更：ISO 8601タイムスタンプ（2026-08-25T09:00）または現在からの期間（30秒、10分、2時間、7日）。メッセージ本文は任意",
  "Check a plugin directory (default: cwd) against the public marketplace's listing rules — manifest, id, bbMarketplace category and screenshots, icon, PLUGIN_OVERVIEW.md, keywords, release tag, GitHub topic or npm tarball, and the live catalog — then print the exact steps to get listed. Listing is self-service: add the bb-plugin topic (GitHub) or keyword (npm), then push a semver tag or npm publish. Never pushes, tags, or publishes":
    "プラグインディレクトリ（デフォルト：cwd）を公開マーケットプレイスの掲載ルール（マニフェスト、ID、bbMarketplaceカテゴリとスクリーンショット、アイコン、PLUGIN_OVERVIEW.md、キーワード、リリースタグ、GitHubトピックまたはnpm tarball、ライブカタログ）に照らして確認し、掲載に必要な正確な手順を出力する。掲載はセルフサービスで、bb-pluginトピック（GitHub）またはキーワード（npm）を追加し、semverタグをプッシュするかnpm publishを実行する。プッシュ、タグ付け、公開は行わない",
  "Check as a GitHub repository or an npm package (default: github when the repo has a github.com remote, else npm)":
    "GitHubリポジトリまたはnpmパッケージとしてチェックします（デフォルト：リポジトリにgithub.comリモートがある場合はgithub、それ以外の場合はnpm）",
  "Check installed plugins for compatible updates":
    "インストールされているプラグインに互換性のある更新があるかどうかを確認する",
  "Check the running and latest BB versions":
    "実行中のBBバージョンと最新のBBバージョンを確認する",
  "Choose a value for an option the provider's model lists (see bb provider models); use true or false for an on/off option (repeatable)":
    "プロバイダーのモデルが一覧表示するオプションの値を選択します（bbプロバイダーモデルを参照）。オン/オフオプションにtrueまたはfalseを使用します（繰り返し可能）",
  "Choose a value for an option, applied on the next turn (repeatable)":
    "オプションの値を選択し、次のターンに適用します（繰り返し可能）",
  "Choose which plugin AI service writes thread titles, commit messages, and voice transcripts":
    "スレッドタイトル、コミットメッセージ、音声文字起こしを書き込むプラグインAIサービスを選択する",
  "Clean up an unused provider-managed environment":
    "使用されていないプロバイダー管理環境をクリーンアップする",
  "Clear model context for an idle or failed thread":
    "アイドル状態または失敗したスレッドのモデルコンテキストをクリアする",
  "Clear the environment display name": "環境表示名をクリアする",
  "Clear the merge-base branch override":
    "マージベースブランチのオーバーライドをクリアする",
  "Clear the parent thread id": "親スレッドIDをクリアする",
  "Clone the project's Git remote on the machine":
    "マシン上でプロジェクトのGitリモートのクローンを作成する",
  "Close a native tab": "ネイティブタブを閉じる",
  "Close a terminal session": "ターミナルセッションを閉じる",
  "Comma-separated expected grouped-prefix ids":
    "カンマ区切りの予期されるグループ化プレフィックスID",
  "Command to run instead of an interactive shell":
    "対話型シェルの代わりに実行するコマンド",
  "Commit changes in an environment": "環境内の変更をコミットする",
  "Compact the idle thread's context first, then send this message when compaction finishes":
    "最初にアイドル状態のスレッドのコンテキストを圧縮し、圧縮が完了したらこのメッセージを送信する",
  "Compatibility notice for removed machine join codes":
    "削除されたマシン参加コードの互換性に関する通知",
  "Compile the plugin into dist/: the bb.server backend bundle (server.js, server.meta.json), plus, when declared, the bb.app frontend bundle (app.js, chunks/ for dynamic imports, app.css, app.meta.json) and the self-contained bb.host daemon bundle (host.js, host.js.map, host.meta.json) — which carries the plugin's host RPC entry, its provider bridge, or both; each *.meta.json stamps SDK/identity metadata; no server required":
    "プラグインをdist/にコンパイルする。bb.serverバックエンドバンドル（server.js、server.meta.json）、宣言されている場合はbb.appフロントエンドバンドル（app.js、動的インポート用のchunks/、app.css、app.meta.json）、および自己完結型のbb.hostデーモンバンドル（host.js、host.js.map、host.meta.json）を生成する。hostバンドルには、プラグインのホストRPCエントリ、プロバイダーブリッジ、またはその両方が含まれる。各*.meta.jsonにはSDKとIDのメタデータが記録される。サーバーは不要",
  "Configure global or project machine environment variables":
    "グローバルまたはプロジェクトマシンの環境変数を構成する",
  "Confining root path": "ルートパスの制限",
  "Confirm deleting a thread with child threads":
    "子スレッドを含むスレッドの削除を確認する",
  "Consume the bootstrap bundle from an environment variable":
    "環境変数からブートストラップバンドルを使用する",
  "Continue from an earlier page": "前のページからの続き",
  "Control an open thread pane in connected BB apps":
    "接続されているBBアプリで開いているスレッドペインを制御する",
  "Copy signed-in cookies from an installed browser into the BB browser":
    "サインイン済みのCookieを、インストールされているブラウザからBBブラウザにコピーする。",
  "Count children of this thread, or 'none' for threads with no parent":
    "このスレッドの子スレッドを数える。'none'を指定すると、親のないスレッドを数える",
  "Count threads in this project": "このプロジェクトのスレッドを数える",
  "Count threads in this status: 'pending' or 'idle' or 'starting' or 'active' or 'stopping' or 'error'":
    "指定したステータスのスレッドを数える：'pending'、'idle'、'starting'、'active'、'stopping'、'error'",
  "Count threads running on this provider":
    "このプロバイダーで実行されているスレッドの数",
  "Count threads whose environment is on this machine":
    "環境がこのマシン上にあるスレッドを数える",
  "Count threads without listing them; excludes archived and hidden threads":
    "スレッドを一覧表示せずに数える。アーカイブ済みと非表示のスレッドは除外する",
  "Create a directory": "ディレクトリを作成する",
  "Create a fresh environment of the given kind (personal or worktree)":
    "指定した種類（personalまたはworktree）の新しい環境を作成する",
  "Create a machine using an installed provider":
    "インストールされているプロバイダーを使用してマシンを作成する",
  "Create a project": "プロジェクトを作成する",
  "Create a queued message with text and attachments":
    "テキストと添付ファイルを含むキュー内のメッセージを作成する",
  "Create a tab in the BB browser profile":
    "BBブラウザプロファイルにタブを作成する",
  "Create a terminal session in exactly one scope":
    "1つのスコープ内でターミナルセッションを作成する",
  "Create a thread section": "スレッドセクションを作成する",
  "Create an environment before any thread; you hold it until you delete it":
    "スレッドより先に環境を作成する。削除するまで保持される",
  "Create missing parent directories": "親ディレクトリがない場合は作成する",
  "Create the terminal with this ID (term_ plus 10 characters); fails if the ID exists":
    "このID（term_で始まるID）でターミナルを作成する。IDが存在する場合は失敗する",
  "Create the thread in Pinned": "ピン留めでスレッドを作成する",
  "Create the thread in a section": "セクション内にスレッドを作成する",
  "Create the thread on a new machine from this machine provider":
    "このマシンプロバイダーから新しいマシン上にスレッドを作成する",
  "Current group-boundary message id": "現在のグループ境界メッセージID",
  "Current tab revision": "現在のタブのリビジョン",
  "Data directory of the imported server (default: BB_DATA_DIR or ~/.bb)":
    "インポートされたサーバーのデータディレクトリ（デフォルト：BB_DATA_DIRまたは~/.bb）",
  "Data directory of the old server copy (default: BB_DATA_DIR or ~/.bb)":
    "古いサーバーのコピーのデータディレクトリ（デフォルト：BB_DATA_DIRまたは~/.bb）",
  "Data directory the server moved away from (default: BB_DATA_DIR or ~/.bb)":
    "サーバーが移動したデータディレクトリ（デフォルト：BB_DATA_DIRまたは~/.bb）",
  "Data directory to import into (default: BB_DATA_DIR or ~/.bb)":
    "インポート先のデータディレクトリ（デフォルト：BB_DATA_DIRまたは~/.bb）",
  "Delete a project and all its threads":
    "プロジェクトとそのすべてのスレッドを削除する",
  "Delete a project source": "プロジェクトソースを削除する",
  "Delete a queued message": "キュー内のメッセージを削除する",
  "Delete a thread permanently": "スレッドを完全に削除する",
  "Delete a thread section and remove its thread assignments":
    "スレッドセクションを削除し、そのセクションへの割り当てを解除する",
  "Delete an editable user-owned skill":
    "編集可能なユーザー所有のスキルを削除する",
  "Delete cached plugin versions that no installed plugin uses, such as versions left by earlier bb releases, rolled-back updates, or interrupted operations, and unrecorded cache directories. Updates and removals already delete what they replace. Never touches a version an installed plugin runs or a local path source":
    "以前のbbリリース、ロールバックされた更新、中断された操作で残ったバージョンや未記録のキャッシュディレクトリなど、インストール済みプラグインが使用していないキャッシュ済みプラグインバージョンを削除する。更新や削除では、置き換えられたものはすでに削除されている。インストール済みプラグインが実行中のバージョンやローカルパスソースには一切変更を加えない",
  "Delete the old server copy left by a move (does not call a server)":
    "移動によって残った古いサーバーのコピーを削除する（サーバーは呼び出さない）。",
  "Delete the recorded failures": "記録された失敗を削除する",
  "Delivery mode: auto or steer": "配信モード：自動またはステア",
  "Deny a command, file-change, plan, or permission interaction":
    "コマンド、ファイル変更、プラン、または権限インタラクションを拒否する",
  "Describe this variable": "この変数の説明",
  "Desktop connection generation": "デスクトップ接続の生成",
  "Desktop window instance ID": "デスクトップウィンドウのインスタンスID",
  "Destination path on this CLI machine": "このCLIマシン上の保存先パス",
  "Destination path override for --clone": "--cloneの宛先パスのオーバーライド",
  "Disable a provider without uninstalling its CLI or disabling its plugin":
    "CLIをアンインストールしたりプラグインを無効にしたりせずにプロバイダーを無効にする",
  "Disable an installed plugin (its code is unloaded)":
    "インストールされているプラグインを無効にする（コードはアンロードされる）",
  "Discover reasoning for this model": "このモデルの推論レベルを確認する",
  "Dispatch at an ISO 8601 timestamp (2026-08-25T09:00) or a duration from now (30s, 10m, 2h, 7d)":
    "ISO 8601タイムスタンプ（2026-08-25T09:00）または今からの期間（30秒、10分、2時間、7日）で送信する。",
  "Download an attachment to this CLI machine":
    "このCLIマシンに添付ファイルをダウンロードする",
  "Download the available bb update and restart bb into it":
    "利用可能なbb更新をダウンロードし、bbを再起動する。",
  "Drop a choice that has not been applied yet (repeatable)":
    "まだ適用されていない選択肢を削除します（繰り返し可能）",
  "Edit the message at this event sequence (default: the latest editable message)":
    "このイベントシーケンスでメッセージを編集します（デフォルト：最新の編集可能なメッセージ）",
  "Enable a provider and its supplying plugin if needed":
    "必要に応じて、プロバイダーとその提供プラグインを有効にします",
  "Enable an installed plugin": "インストールされているプラグインを有効にする",
  "Enroll this machine using a private bootstrap bundle":
    "プライベートブートストラップバンドルを使用してこのマシンを登録する",
  "Entry names or root-relative paths (using /) to skip instead of the default set":
    "デフォルトのセットの代わりにスキップするエントリ名またはルート相対パス（/を使用）",
  "Environment display name": "環境表示名",
  "Environment provider; defaults to worktree (personal workspace for the personal project)":
    "環境プロバイダー。デフォルトはワークツリー（個人プロジェクトの個人ワークスペース）",
  "Environment whose machine providers should be used":
    "マシンプロバイダーを使用する環境",
  "Environment workspace (mutually exclusive with machine)":
    "環境ワークスペース（マシンと相互に排他的）",
  "Environment-scoped terminal": "環境スコープのターミナル",
  "Execution machine ID or unambiguous name": "実行マシンIDまたは明確な名前",
  "Existing environment ID or unmanaged workspace path":
    "既存の環境IDまたは管理対象外のワークスペースパス",
  "Experimental built-in desktop browser control":
    "実験的な組み込みデスクトップブラウザコントロール",
  "Export the bb server's data to an archive":
    "bbサーバーのデータをアーカイブにエクスポートする",
  "Fetch fresh usage instead of a cached result":
    "キャッシュされた結果の代わりに新しい使用状況を取得する",
  "File content": "ファイルの内容",
  "File path on this CLI machine (not the thread execution host)":
    "このCLIマシン上のファイルパス（スレッド実行ホストではない）",
  "Filename stored in attachment metadata":
    "添付ファイルのメタデータに保存されるファイル名",
  "Filter by environment ID": "環境IDによるフィルター",
  "Filter by exact method name": "正確なメソッド名でフィルタリングする",
  "Filter by machine ID or active machine name":
    "マシンIDまたはアクティブなマシン名によるフィルター",
  "Filter by parent thread ID": "親スレッドIDによるフィルター",
  "Filter by project ID (defaults to all projects)":
    "プロジェクトIDによるフィルター（デフォルトはすべてのプロジェクト）",
  "Filter by thread section ID": "スレッドセクションIDによるフィルター",
  "Filter to rows one plugin is holding: plugin:<plugin-id>":
    "1つのプラグインが保持している行にフィルターします：plugin:<plugin-id>",
  "Find git repositories used recently on a machine":
    "マシン上で最近使用されたGitリポジトリを検索する",
  "Finish removing a disconnected machine whose environment cleanup failed, leaving its files on disk":
    "環境のクリーンアップが失敗し、ファイルがディスク上に残った、切断されたマシンの削除を完了する",
  "Forget a marketplace. bb-official and bb-community cannot be removed. Installed plugins keep their direct sources":
    "マーケットプレイスを削除する。bb-officialとbb-communityは削除できない。インストール済みプラグインは直接のソースを保持する",
  "Fork a thread at its tip or a source event sequence":
    "スレッドの先端またはソースイベントシーケンスでスレッドをフォークする",
  "Fork after the source turn containing this event sequence":
    "このイベントシーケンスを含むソースターン後のフォーク",
  "Fuzzy file query": "ファイルのあいまい検索",
  "Fuzzy path query": "パスのあいまい検索",
  "Generate a new token, invalidating the old one":
    "新しいトークンを生成し、古いトークンを無効化する",
  "Get the final output of a thread": "スレッドの最終出力を取得する",
  "Git remote URL override for --clone":
    "--cloneのGitリモートURLオーバーライド",
  "Give every sweep item that needs recovery a fresh retry budget; they run on the next sweep":
    "回復が必要なすべてのスイープ項目に新しい再試行予算を与えます。次のスイープで実行される",
  "Grant a permission interaction": "権限インタラクションを承認する",
  "Grant scope: turn or session": "付与範囲：ターンまたはセッション",
  "Group the count by host, provider, or project":
    "ホスト、プロバイダー、またはプロジェクトごとに数をグループ化する",
  "Import a thread file to bring back a deleted thread":
    "スレッドファイルをインポートして削除されたスレッドを復活させる",
  "Include archived threads": "アーカイブされたスレッドを含める",
  "Include available public release metadata":
    "利用可能な公開リリースのメタデータを含める",
  "Include directories": "ディレクトリを含める",
  "Include disabled providers and providers whose plugins are disabled":
    "無効なプロバイダーとプラグインが無効になっているプロバイダーを含める",
  "Include disposable provider sandboxes alongside persistent machines":
    "永続マシンと一緒に使い捨てのプロバイダーサンドボックスを含める",
  "Include files": "ファイルを含める",
  "Include hidden threads": "隠しスレッドを含める",
  "Include the personal project": "個人プロジェクトを含める",
  "Initial HTTP(S) URL; defaults to about:blank":
    "初期HTTP(S) URL。デフォルトはabout:blankです",
  "Initial prompt for the thread (required unless --prompt-file is given)":
    "スレッドの最初のプロンプト（--prompt-fileが指定されない限り必須）",
  "Initial terminal columns (default: 200)":
    "ターミナルの初期列数（デフォルト：200）",
  "Initial terminal rows (default: 50)":
    "ターミナルの初期行数（デフォルト：50）",
  "Inspect and apply bb and provider CLI updates":
    "bbおよびプロバイダーCLIの更新を確認して適用する",
  "Inspect and apply in-app updates to bb itself":
    "bb自体のアプリ内更新を確認して適用する",
  "Inspect and install provider CLIs on a machine":
    "マシン上のプロバイダーCLIを確認してインストールする",
  "Inspect and manage projects": "プロジェクトを確認して管理する",
  "Inspect and operate on first-class environments":
    "ファーストクラス環境を確認して操作する",
  "Inspect and resolve thread interactions":
    "スレッドのインタラクションを確認して解決する",
  "Inspect and update BB settings": "BB設定を確認して更新する",
  "Inspect and update persisted thread panel tabs":
    "保存されたスレッドパネルタブを確認して更新する",
  "Inspect discoverable plugin RPC methods":
    "検出可能なプラグインRPCメソッドを確認する",
  "Inspect execution machines": "実行マシンを確認する",
  "Inspect local bb CLI diagnostics": "ローカルbb CLIの診断情報を確認する",
  "Inspect skills.sh registry entries":
    "skills.shレジストリのエントリを確認する",
  "Install a canonical skills.sh entry into bb user skills":
    "skills.shの正規エントリをbbユーザースキルにインストールする",
  "Install a catalog entry by name or <entry>@<marketplace>, a Git repository URL, a local path, builtin:<name>, git:<url>[@<ref|semver-range>], or npm:<name>@<version>. A catalog entry from bb-community or a third-party marketplace is not reviewed by BB, so its confirmation names the marketplace, the author, and the exact resolved source (managed sources validate engines ranges and build artifacts; bundled plugin ids are reserved)":
    "カタログエントリを、名前または<entry>@<marketplace>、GitリポジトリURL、ローカルパス、builtin:<name>、git:<url>[@<ref|semver-range>]、npm:<name>@<version>のいずれかでインストールする。bb-communityまたはサードパーティマーケットプレイスのカタログエントリはBBによるレビュー対象外のため、確認画面にはマーケットプレイス、作成者、解決された正確なソースが表示される（管理ソースではenginesの範囲とビルド成果物を検証する。同梱プラグインIDは予約済み）",
  "Install an export into a local data directory (does not call a server)":
    "エクスポートをローカルデータディレクトリにインストールします（サーバーを呼び出しません）。",
  "Install bb's built-in CLI skills into ~/.agents/skills and ~/.claude/skills on a machine":
    "bbの組み込みCLIスキルをマシン上の~/.agents/skillsおよび~/.claude/skillsにインストールする。",
  "Install one plugin directory of a multi-plugin git:/path: repository":
    "マルチプラグインgit:/path:リポジトリの1つのプラグインディレクトリをインストールする",
  "Install or update a registered provider CLI by provider ID":
    "プロバイダーIDによる登録済みプロバイダーCLIのインストールまたは更新",
  "Install the .bb/plugins.json entry with this name (git:/path: repositories)":
    "この名前で .bb/plugins.json エントリをインストールします（git:/path: リポジトリ）",
  "Install the bb CLI for use outside bb, on the computer that runs the bb server":
    "bbサーバーを実行するコンピューターに、bbの外部で使用するbb CLIをインストールする。",
  "JSON array of tab descriptors": "タブ記述子のJSON配列",
  "JSON value for an --environment-provider that declares inputs (`bb environment providers --json` shows the schema)":
    "入力を宣言する--environment-providerのJSON値（`bb environment providers --json`はスキーマを示します）",
  "Keep this computer connected as a machine with a background service after its server moved away":
    "サーバーが移動された後も、このコンピューターをバックグラウンドサービスを備えたマシンとして接続したままにします",
  "Lease duration; defaults to five minutes, maximum thirty":
    "リース期間。デフォルトは5分、最大30分",
  "Let an old server copy left by a move start again (does not call a server)":
    "移動によって残された古いサーバーのコピーを再び開始します（サーバーを呼び出しません）",
  "Let bb account and bb connect start from an imported server copy (does not call a server)":
    "bbアカウントとbb接続をインポートされたサーバーコピーから開始します（サーバーは呼び出しません）。",
  "Limit to one machine": "1台のマシンに制限する",
  "Line number to focus": "フォーカスする行番号",
  "Link the bb CLI into a folder on PATH":
    "bb CLIをPATH上のフォルダーにリンクする。",
  "List a project's folders on a machine: the main folder first, then the extra folders (--json lists the extra folders only)":
    "マシン上のプロジェクトのフォルダーを一覧表示する。メインフォルダー、次に追加のフォルダーの順で表示する（--jsonは追加のフォルダーのみを一覧表示する）。",
  "List a project's prompt history":
    "プロジェクトのプロンプト履歴を一覧表示する",
  "List a ready environment's git repositories: its main folder, extra folders, and repos found inside them":
    "準備が整った環境のGitリポジトリ（メインフォルダー、追加フォルダー、およびその中にあるリポジトリ）を一覧表示する。",
  "List a thread's native browser tabs":
    "スレッドのネイティブブラウザタブを一覧表示する",
  "List a thread's prompt history": "スレッドのプロンプト履歴を一覧表示する",
  "List a thread's running background tasks":
    "スレッドで実行中のバックグラウンドタスクを一覧表示する",
  "List and stop the background commands and agents running in a thread":
    "スレッド内で実行されているバックグラウンドコマンドとエージェントを一覧表示して停止する",
  "List available models for a provider":
    "プロバイダーで利用可能なモデルを一覧表示する",
  "List available providers": "利用可能なプロバイダーを一覧表示する",
  "List background sweep items that keep failing, including those that need recovery":
    "回復が必要なものも含め、失敗し続けるバックグラウンドスイープ項目を一覧表示する。",
  "List branches available for a project source":
    "プロジェクトソースで利用可能なブランチを一覧表示する",
  "List browsers on the desktop host whose cookies can be imported":
    "Cookieをインポートできるデスクトップホスト上のブラウザを一覧表示する",
  "List built-in and custom themes and the active palette":
    "組み込みテーマ、カスタムテーマ、およびアクティブなパレットを一覧表示する",
  "List connected desktop windows on a host":
    "ホスト上で接続されているデスクトップウィンドウを一覧表示する",
  "List effective keybindings and overrides":
    "有効なキーバインドとオーバーライドを一覧表示する",
  "List environments, including destroyed ones when requested":
    "指定した場合は破棄済みの環境も含めて一覧表示する",
  "List every UI preference with its value and revision":
    "すべてのUI設定を値とリビジョンとともに一覧表示する",
  "List execution machines": "実行マシンを一覧表示する",
  "List files in a project workspace":
    "プロジェクトワークスペース内のファイルを一覧表示する",
  "List files included in an installed skill":
    "インストールされたスキルに含まれるファイルを一覧表示する",
  "List installed and discovered skills":
    "インストール済みおよび検出されたスキルを一覧表示する",
  "List installed machine providers":
    "インストールされているマシンプロバイダーを一覧表示する",
  "List installed plugins and their status":
    "インストールされているプラグインとそのステータスを一覧表示する",
  "List interactions for a thread": "スレッドのインタラクションを一覧表示する",
  "List matching files and directories":
    "一致するファイルとディレクトリを一覧表示する",
  "List plugin installs that are queued or running, and those that finished in the last ten minutes. Installs run one at a time on the server and continue when the CLI or app disconnects":
    "キュー内または実行中のプラグインインストールと、過去10分間に完了したインストールを一覧表示する。インストールはサーバー上で1つずつ実行され、CLIまたはアプリが切断されても継続する",
  "List projects": "プロジェクトの一覧表示",
  "List prompt history across threads and projects":
    "スレッドおよびプロジェクト全体のプロンプト履歴を一覧表示する",
  "List prompt history newest first": "プロンプト履歴を新しい順に一覧表示する",
  "List provider commands and skills available to a project":
    "プロジェクトで利用できるプロバイダーのコマンドとスキルを一覧表示する",
  "List queued messages; omit the thread to list every one":
    "キュー内のメッセージを一覧表示する。スレッドを省略するとすべて一覧表示する",
  "List registered environment providers":
    "登録されている環境プロバイダーを一覧表示する",
  "List routes in order with their status and address":
    "ルートをステータスとアドレスとともに順番に一覧表示する",
  "List structurally eligible providers for this project":
    "このプロジェクトで構造的に利用可能なプロバイダーを一覧表示する",
  "List terminal sessions in exactly one scope":
    "正確に1つのスコープ内のターミナルセッションを一覧表示する",
  "List the marketplaces bb reads catalogs from":
    "bbがカタログを読み込むマーケットプレイスを一覧表示する",
  "List the session options the thread's agent reports, or choose values applied on the thread's next turn":
    "スレッドのエージェントが報告するセッションオプションを一覧表示するか、スレッドの次のターンに適用する値を選択する",
  "List the slash commands the thread's agent has advertised":
    "スレッドのエージェントが公開したスラッシュコマンドを一覧表示する",
  "List thread sections": "スレッドセクションを一覧表示する",
  "List threads": "スレッドの一覧表示",
  "List what would be deleted without deleting it":
    "削除せずに、削除対象を一覧表示する",
  "List, add or remove, and order the routes devices use to reach this server":
    "デバイスがこのサーバーに到達するために使用するルートを一覧表示、追加、削除し、順序を並べ替える。",
  "List, inspect, edit, install, and remove skills":
    "スキルの一覧表示、確認、編集、インストール、および削除",
  "Local SKILL.md to upload": "アップロードするローカルSKILL.md",
  "Local path source": "ローカルパスソース",
  "MIME type (inferred from filename by default)":
    "MIMEタイプ（デフォルトではファイル名から推測）",
  "Machine ID": "マシンID",
  "Machine ID or name that should run the server":
    "サーバーを実行するマシンIDまたは名前",
  "Machine provider ID": "マシンプロバイダーID",
  "Machine to create it on; defaults to the project's default checkout machine":
    "作成するマシン。デフォルトはプロジェクトのデフォルトのチェックアウトマシンです",
  "Machine to install onto (repeatable, defaults to every connected persistent machine)":
    "インストール先のマシン（反復可能、デフォルトは接続されているすべての永続マシン）",
  "Machine to report on (repeatable, defaults to every persistent machine)":
    "レポート対象のマシン（反復可能、デフォルトはすべての永続マシン）",
  "Machine to scan": "スキャンするマシン",
  "Machine whose checkout gets the folder (default: this machine)":
    "このフォルダーを追加するチェックアウトのマシン（デフォルト：このマシン）",
  "Machine whose checkout has the folder (default: this machine)":
    "このフォルダーがあるチェックアウトのマシン（デフォルト：このマシン）",
  "Machine whose checkout loses the folder (default: this machine)":
    "このフォルダーを削除するチェックアウトのマシン（デフォルト：このマシン）",
  "Machine whose checkout to read (default: this machine)":
    "読み取るチェックアウトのマシン（デフォルト：このマシン）",
  "Machine whose provider usage should be shown":
    "プロバイダーの使用状況を表示するマシン",
  "Machine whose providers should be used": "プロバイダーを使用するマシン",
  "Machine-scoped terminal": "マシンスコープのターミナル",
  "Manage BB plugins": "BBプラグインの管理",
  "Manage extra folders every thread of a project can read and write on a machine":
    "プロジェクトのすべてのスレッドがマシン上で読み書きできる追加のフォルダーを管理する",
  "Manage how devices reach the bb server, and move, export, or import it":
    "デバイスがbbサーバーに到達する方法と、bbサーバーを移動、エクスポート、またはインポートする方法を管理する",
  "Manage keyboard settings and shortcut overrides":
    "キーボード設定とショートカットの上書きを管理する",
  "Manage project sources": "プロジェクトソースを管理する",
  "Manage providers and inspect their models":
    "プロバイダーを管理し、そのモデルを確認する",
  "Manage queued thread messages": "キュー内のスレッドメッセージを管理する",
  "Manage server-synced UI preferences such as sidebar layout and navigation":
    "サイドバーのレイアウトやナビゲーションなど、サーバーと同期されたUI設定を管理する",
  "Manage terminal sessions across threads, environments, and machines":
    "スレッド、環境、マシン全体でターミナルセッションを管理する",
  "Manage the app favicon color without changing the theme":
    "テーマを変更せずにアプリのファビコンの色を管理する",
  "Manage the app theme and favicon color":
    "アプリのテーマとファビコンの色を管理する",
  "Manage the plugin marketplaces bb reads catalogs from":
    "プラグインマーケットプレイスを管理する。bbはカタログを読み取る。",
  "Manage thread sections": "スレッドセクションの管理",
  "Manage threads": "スレッドを管理する",
  "Mark a thread read": "スレッドを既読としてマークする",
  "Mark a thread unread": "スレッドを未読としてマークする",
  "Mark the last update result as seen": "前回の更新結果を既知としてマークする",
  "Mark the new source as default": "新しいソースをデフォルトとしてマークする",
  "Mark this source as default": "このソースをデフォルトとしてマークする",
  "Maximum branches": "最大分岐数",
  "Maximum entries": "最大エントリ数",
  "Maximum entries to print: events for json (oldest first, default 100); user-message turns for minimal/verbose (newest first, default 20, max 100)":
    "出力する最大エントリ数：jsonではイベント（古い順、デフォルト100）、minimal/verboseではユーザーメッセージのターン（新しい順、デフォルト20、最大100）",
  "Maximum entries to return": "返される最大エントリ数",
  "Maximum files": "最大ファイル数",
  "Maximum history entries": "履歴エントリの最大数",
  "Maximum paths": "最大パス数",
  "Maximum results per group (1-50)": "グループごとの最大結果数（1〜50）",
  "Message mode: steer (default), queue, or auto (steer a live turn, else start one)":
    "メッセージモード：steer（デフォルト）、queue、またはauto（実行中のターンをステアし、なければ新しいターンを開始）",
  "Model ID for the thread. Omit to use the project's remembered default for the resolved provider":
    "スレッドのモデルID。省略すると、解決されたプロバイダーについてプロジェクトで記憶されたデフォルトを使用する",
  "Model ID for this message": "このメッセージのモデルID",
  "Model ID to send it with; the message text is optional":
    "送信に使用するモデルID。メッセージ本文は任意",
  "Model override for the queued message":
    "キュー内のメッセージのモデルオーバーライド",
  "Move a file or directory": "ファイルまたはディレクトリを移動する",
  "Move a pinned thread between adjacent pinned threads":
    "ピン留めされたスレッドを隣接するピン留めされたスレッド間に移動する",
  "Move a project between adjacent projects":
    "隣接するプロジェクト間でプロジェクトを移動する",
  "Move a queued message between adjacent messages":
    "キュー内のメッセージを隣接するメッセージ間で移動する",
  "Move existing bb server data on the target aside before the move":
    "移動前にターゲット上の既存のbbサーバーデータを脇に移動する。",
  "Move the bb server to another machine (experimental)":
    "bbサーバーを別のマシンに移動します（実験的）",
  "Move the thread into a section": "スレッドをセクションに移動する",
  "Moved to bb git branches": "bb gitブランチに移動しました",
  "Moved to bb git diff": "bb git diffに移動しました",
  "Moved to bb git file": "bb gitファイルに移動",
  "Moved to bb git files": "bb gitファイルに移動",
  "Moved to bb git patch": "bb gitパッチに移動",
  "Moved to bb git status": "bb gitステータスに移動しました",
  "Moved to bb git viewed": "bb gitに移動しました",
  "New credential file (mode 0600); endpoint works only on browser host":
    "新しい認証情報ファイル（モード0600）。エンドポイントはブラウザホスト上でのみ動作する",
  "New local JPEG file": "新しいローカルJPEGファイル",
  "New local path for a local path source":
    "ローカルパスソースの新しいローカルパス",
  "Next pinned thread, or omit for the end":
    "次のピン留めスレッド、または最後を省略",
  "Next project, or omit for the end": "次のプロジェクト、または最後まで省略",
  "Next queued message, or omit for the end":
    "キュー内の次のメッセージ、または末尾を省略",
  "Number of lines to show": "表示する行数",
  "Only close if no user input was sent":
    "ユーザー入力が送信されなかった場合にのみ閉じます",
  "Only count failures newer than this (for example 24h or 7d)":
    "これより新しい障害のみをカウントします（たとえば、24時間または7日）。",
  "Only environments in this project": "このプロジェクト内の環境のみ",
  "Only environments in this status: provisioning, ready, error, destroyed":
    "このステータスの環境のみ：プロビジョニング、準備完了、エラー、破棄されました",
  'Only environments kept alive by this holder: "user" or "plugin:<plugin-id>"':
    "このホルダーによって維持される環境のみ：「ユーザー」または「プラグイン：<plugin-id>」",
  "Only environments on this machine": "このマシン上の環境のみ",
  "Only environments produced by this environment provider":
    "この環境プロバイダーによって作成された環境のみ",
  "Only output chunks from this sequence":
    "このシーケンスからのチャンクのみを出力する",
  "Only the environment its provider named with this instance key":
    "このインスタンスキーでプロバイダーが名前を付けた環境のみ",
  "Only write when the current hash matches":
    "現在のハッシュが一致する場合にのみ書き込みます",
  "Open a BB thread, optionally with a file in its panel":
    "BBスレッドを開きます（オプションでパネルにファイルを含めることもできる）",
  "Open in right, down, left, top, or replace placement; edge placements add panes through pane 8, then replace the focused pane":
    "右、下、左、上、または置換で開く。端への配置ではペイン8まで追加し、その後はフォーカス中のペインを置き換える",
  "Optional first prompt; omit for an idle fork":
    "オプションの最初のプロンプト。アイドルフォークの場合は省略する",
  "Optional transcription context": "オプションの文字起こしコンテキスト",
  "Output JSON": "JSONを出力する",
  "Output format: json (raw events), minimal (compact timeline), verbose (expanded timeline)":
    "出力形式：json（生のイベント）、最小限（コンパクトなタイムライン）、冗長（拡張されたタイムライン）",
  "Output the raw update results as JSON": "生の更新結果をJSONとして出力する",
  "Owning thread ID": "所有スレッドID",
  "Pane action: maximize, restore, toggle, spotlight, or clear-spotlight":
    "ペインのアクション：最大化、復元、切り替え、スポットライト、またはスポットライトのクリア",
  "Parent the new thread to BB_THREAD_ID":
    "新しいスレッドをBB_THREAD_IDの親にします",
  "Parent thread ID for worker thread links":
    "ワーカースレッドリンクの親スレッドID",
  "Permission mode: accept-edits, auto, or full":
    "権限モード：accept-edits、auto、またはfull",
  "Persist agent-only context on the fork start":
    "フォーク開始時にエージェント専用コンテキストを保持する",
  "Persisted non-secret inputs for --new-machine or a composed --environment-provider; store credentials in plugin settings":
    "--new-machineまたは合成された--environment-providerの永続的な非シークレット入力。認証情報をプラグイン設定に保存する",
  "Pin a thread": "スレッドをピン留めする",
  "Plugin that registers the service, when several plugins use the same service id":
    "複数のプラグインが同じサービスIDを使用する場合に、サービスを登録するプラグイン",
  "Point one of a project's extra folders at another path":
    "プロジェクトの追加フォルダーの1つを別のパスに指定する",
  "Poll for new lines every second (Ctrl+C to stop)":
    "新しい行を毎秒ポーリングします（停止するにはCtrl+C）",
  "Polling interval as a number of milliseconds or a duration with a unit (500ms, 90s, 5m, 2h) (default: starts at 100ms and backs off to 1s)":
    "ポーリング間隔（ミリ秒数、または500ms・90s・5m・2hなどの単位付き期間）。デフォルトは100msから開始し、最大1sまで間隔を空ける",
  "Press Enter after the text": "テキストの後にEnterキーを押する",
  "Previous pinned thread, or omit for the start":
    "前のピン留めスレッド、または開始時に省略",
  "Previous project, or omit for the start":
    "前のプロジェクト、または開始時に省略",
  "Previous queued message, or omit for the start":
    "以前にキュー内のメッセージ、または開始時に省略",
  "Print a plugin's log: bb.log output plus its load, handler, service and host-worker failures":
    "プラグインのログを出力します：bb.log出力とそのロード、ハンドラー、サービス、およびホストワーカーのエラー",
  "Print an installed skill file":
    "インストールされているスキルファイルを出力する",
  "Print changed tab snapshots every two seconds until interrupted":
    "中断されるまで、変更されたタブのスナップショットを2秒ごとに出力する",
  "Print machine-readable JSON output": "機械可読なJSONを出力する",
  "Print machine-readable JSON output (alias for --format json)":
    "機械可読なJSONを出力します（--format jsonのエイリアス）",
  "Print machine-readable download metadata":
    "機械可読なダウンロードメタデータを出力する",
  "Print one message: the msg value of a message link or @thread:<id>#msg=<seq> mention":
    "1つのメッセージを出力します：メッセージリンクのmsg値、または@thread:<id>#msg=<seq>メンション",
  "Print plain text, with colors and progress redraws removed":
    "色と進行状況の再描画を削除したプレーンテキストを出力する。",
  "Print terminal output from daemon scrollback":
    "デーモンのスクロールバックからのターミナル出力を表示する。",
  "Print the checklist without moving": "移動せずにチェックリストを出力する",
  "Print the directory where custom themes live":
    "カスタムテーマが存在するディレクトリを出力する。",
  'Print the plugin\'s HTTP token (for routes registered with auth: "token")':
    'プラグインのHTTPトークンを出力します（認証："token"で登録されたルートの場合）',
  "Print the theme's CSS (custom and plugin themes only)":
    "テーマのCSSを出力します（カスタムテーマとプラグインテーマのみ）",
  "Print the uploaded attachment DTO":
    "アップロードされた添付ファイルのDTOを出力する",
  "Print the whole thread by paging through every entry (cannot be combined with --limit)":
    "すべてのエントリをページングしてスレッド全体を出力します（--limitと組み合わせることはできません）",
  "Project ID": "プロジェクトID",
  "Project ID (defaults to BB_PROJECT_ID or personal)":
    "プロジェクトID（デフォルトはBB_PROJECT_IDまたは個人）",
  "Project environment workspace": "プロジェクト環境ワークスペース",
  "Project name": "プロジェクト名",
  "Project source machine": "プロジェクトソースマシン",
  "Project source path": "プロジェクトのソースパス",
  "Project to create it in": "作成するプロジェクト",
  "Project whose checkout on the machine the provider reads its models and options from":
    "マシン上のチェックアウトでプロバイダーがそのモデルとオプションを読み取るプロジェクト",
  "Provide a free-text answer": "自由記述での回答",
  "Provider ID": "プロバイダーID",
  "Provider ID for the thread. Omit to use the project's remembered provider choice":
    "スレッドのプロバイダーID。省略すると、プロジェクトで記憶されたプロバイダーの選択を使用する",
  "Provider inputs as JSON": "プロバイダー入力（JSON形式）",
  "Provider inputs as JSON; `bb environment providers --json` shows each schema":
    "プロバイダー入力（JSON形式）。`bb environment providers --json`で各スキーマを確認できます",
  "Put routes first in this order; unlisted routes keep their default rank after them":
    "この順序でルートを最初に置きます。リストされていないルートはその後もデフォルトのランクを維持する",
  "Re-read one marketplace catalog, or every one of them. Discovery metadata and icons only: a refresh never installs, updates, or runs plugin code":
    "マーケットプレイスのカタログを1つ、またはすべて再読み込みする。取得するのはメタデータとアイコンのみで、更新によってプラグインコードがインストール・更新・実行されることはない",
  "Read JSON input from a file; defaults to null":
    "ファイルからJSON入力を読み取ります。デフォルトはnullです",
  "Read a file": "ファイルを読む",
  "Read a value from stdin; remove one trailing newline":
    "標準入力から値を読み取ります。末尾の改行を1つ削除する",
  "Read and manage files on BB machines":
    "BBマシン上のファイルの読み取りと管理",
  "Read bytes from stdin": "標準入力からバイトを読み取る",
  "Read file content from stdin": "標準入力からファイルの内容を読み取ります",
  "Read marketplace.json from this directory of a git: repository instead of its root":
    "ルートではなくgit:リポジトリのこのディレクトリからmarketplace.jsonを読み取ります。",
  "Read project workspace file content":
    "プロジェクトワークスペースファイルの内容を読み取る",
  "Read the bootstrap bundle from a file":
    "ファイルからブートストラップバンドルを読み取る",
  "Read the first prompt from a file instead of --prompt; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "--promptの代わりにファイルから最初のプロンプトを読み取る。-を使用すると標準入力を読み取る。複数行のテキストにはこれが推奨される。二重引用符の内側では、bbが認識する前にシェルが`backticks`と$(...)を実行する。",
  "Read the initial prompt from a file instead of --prompt; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "--promptではなくファイルから最初のプロンプトを読み取る。-を使用すると標準入力を読み取る。複数行のテキストにはこれが推奨される。二重引用符の内側では、bbが認識する前にシェルが`backticks`と$(...)を実行する。",
  "Read the message from a file instead of [message]; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "[メッセージ]の代わりにファイルからメッセージを読み取る。-を使用すると標準入力を読み取る。複数行のテキストにはこれが推奨される。二重引用符内では、bbが認識する前にシェルが`backticks`と$(...)を実行する。",
  "Read the replacement message from a file; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "ファイルから置換メッセージを読み取る。-を使用すると標準入力を読み取る。複数行のテキストにはこれが推奨される。二重引用符内では、bbが認識する前にシェルが`backticks`と$(...)を実行する。",
  "Reasoning level id the model lists: low, medium, high, xhigh, max, or a provider-specific id":
    "モデルが一覧表示する推論レベルID: low、medium、high、xhigh、max、またはプロバイダー固有のID",
  "Reconcile provider compute with the machine's recorded state":
    "プロバイダーのコンピュートとマシンの記録済み状態を照合する",
  "Reconnect a machine, keeping its host ID":
    "ホストIDを維持したままマシンを再接続する",
  "Recursively list files": "ファイルを再帰的に一覧表示する",
  "Reload BB's managed configuration": "BBの管理対象設定をリロードする",
  "Reload one plugin, or all plugins":
    "1つのプラグインまたはすべてのプラグインをリロードする",
  "Remove a directory recursively": "ディレクトリを再帰的に削除する",
  "Remove a file or directory": "ファイルまたはディレクトリを削除する",
  "Remove an extra folder from a project":
    "プロジェクトから余分なフォルダーを削除する",
  "Remove an installed plugin and delete its settings, secrets, stored files, and schedules (git:/npm: managed files are deleted; local path sources stay on disk). To move a local plugin to another directory, install the new path instead":
    "インストール済みプラグインを削除し、その設定、シークレット、保存済みファイル、スケジュールを削除する（git:/npm:管理対象ファイルは削除され、ローカルパスソースはディスク上に残る）。ローカルプラグインを別のディレクトリに移すには、代わりに新しいパスをインストールする",
  "Remove its send time so it goes once nothing else holds it; the message text is optional":
    "送信時間を削除する。他に保持するものがなくなると送信される。メッセージテキストは任意",
  "Remove local-network (stops listening on LAN addresses) or direct (clears its URL)":
    "ローカルネットワーク（LANアドレスでの待ち受けを停止）またはdirect（URLをクリア）を削除する",
  "Remove the thread from its section": "スレッドをそのセクションから削除する",
  "Remove this project's override and restore inheritance":
    "このプロジェクトのオーバーライドを削除し、継承を復元する",
  "Rename a terminal session": "ターミナルセッションの名前を変更する",
  "Rename a thread section": "スレッドセクションの名前を変更する",
  "Rename an execution machine": "実行マシンの名前を変更する",
  "Replace a terminal with a shell in the same scope":
    "ターミナルを同じスコープ内のシェルに置き換えます。",
  "Replace a thread's title with one generated from its task and latest messages":
    "スレッドのタイトルを、そのタスクと最新のメッセージから生成されたタイトルに置き換えます。",
  "Replace an accepted user message and rerun from that point":
    "受け入れられたユーザーメッセージを置き換えて、その時点から再実行する",
  "Replace an editable skill's SKILL.md from a local file":
    "編集可能なスキルのSKILL.mdをローカルファイルから置き換えます",
  "Replace persisted panel tabs with revision checking":
    "永続化されたパネルタブをリビジョンチェックで置き換えます",
  "Replacement message text": "置換メッセージテキスト",
  "Report whether the SDK surface is current; write nothing":
    "SDKのサーフェスが最新かどうかを報告する。何も書き込まない",
  "Request compaction of an idle or errored thread's context":
    "アイドル状態またはエラーが発生したスレッドのコンテキストの圧縮をリクエストする",
  "Request provider cleanup; refused while threads are live or stopping":
    "プロバイダーのクリーンアップを要求する。スレッドが実行中または停止中の間は拒否される",
  "Reset a UI preference to its default": "UI設定をデフォルトにリセットする",
  "Reset one command override or all keyboard overrides":
    "1つのコマンドオーバーライドまたはすべてのキーボードオーバーライドをリセットする",
  "Reset the favicon color without changing the theme":
    "テーマを変更せずにファビコンの色をリセットする",
  "Reset to the Default theme": "デフォルトのテーマにリセット",
  "Resize a terminal session": "ターミナルセッションのサイズを変更する",
  "Resolve a git: semver range over <prefix>vX.Y.Z tags (monorepo tagging)":
    "<prefix>vX.Y.Zタグ上のgit: semver範囲を解決します（モノリポジトリのタグ付け）",
  "Restore the workspace of a thread whose environment was destroyed, when its environment provider supports restoring":
    "環境プロバイダーが復元をサポートしている場合、環境が破棄されたスレッドのワークスペースを復元する。",
  "Results per page; above 48 leaves lifetime install counts unresolved":
    "ページあたりの結果数。48を超えると累計インストール数は未解決のままになる",
  "Resume a suspended provider-managed execution machine":
    "サスペンド中のプロバイダー管理実行マシンを再開する",
  "Retry a failed provider teardown immediately":
    "失敗したプロバイダーの破棄を直ちに再試行する",
  "Retry a pending daemon protocol update now":
    "保留中のデーモンプロトコル更新を今すぐ再試行する",
  "Retry the failed turn on a thread": "失敗したスレッドのターンを再試行する",
  "Retry this turn request id specifically; fails when it is not the thread's failed turn":
    "このターンのリクエストIDを指定して再試行する。スレッドの失敗したターンでない場合は失敗する",
  "Return at most the last N bytes of output": "出力の最後のNバイトまでを返す",
  "Return events after this sequence number; json format only":
    "このシーケンス番号より後のイベントを返す。json形式のみ",
  "Return once new output contains text, ignoring terminal escapes":
    "新しい出力にテキストが含まれると、ターミナルエスケープを無視して戻る。",
  "Return once new output matches a regular expression, ignoring terminal escapes":
    "新しい出力が正規表現に一致すると、ターミナルエスケープを無視して戻ります。",
  "Return once the output contains this text instead of waiting for exit":
    "出力にこのテキストが含まれると、終了を待たずに戻ります。",
  "Return once the output matches this regular expression instead of waiting for exit":
    "出力がこの正規表現と一致したら、終了を待たずに戻ります",
  "Return once the update starts instead of following it":
    "更新が開始されたら、従うのではなく戻る",
  "Return the creating host ID immediately": "作成中のホストIDをすぐに返す",
  "Reuse a stable key when retrying creation":
    "作成を再試行するときに安定したキーを再使用する",
  "Reveal a native tab in its desktop window":
    "デスクトップウィンドウにネイティブタブを表示する",
  "Revision returned by bb skill show --json":
    "`bb skill show --json`が返すリビジョン",
  "Revoke and remove an execution machine": "実行マシンを取り消して削除する",
  "Run a command in a new terminal and return its output and exit code":
    "新しいターミナルでコマンドを実行し、その出力と終了コードを返す。",
  "Run a plugin's CLI command (explicit form of `bb <command> ...`)":
    "プラグインのCLIコマンドを実行します（`bb <command> ...`の明示的な形式）",
  "Run a sample through the current choice for thread-title or commit-message":
    "thread-titleまたはcommit-messageの現在の選択に従ってサンプルを実行する。",
  "Run every available provider CLI install/update":
    "利用可能なプロバイダーCLIのインストール/更新をすべて実行する。",
  "Run in a terminal with this ID (term_ plus 10 characters); a retry with the same ID fails instead of running twice":
    "このID（term_プラス10文字）でターミナルを実行する。同じIDで再試行すると、二重実行せずに失敗する",
  "Run on an environment provider by id (list them with `bb environment providers`)":
    "環境プロバイダーIDを指定して実行する（一覧は`bb environment providers`で表示）",
  "Run the checks (required; bb never publishes for you)":
    "チェックを実行します（必須。BBは決して公開しません）",
  "Save a native tab screenshot without focusing it":
    "ネイティブタブのスクリーンショットをフォーカスせずに保存する",
  "Save the thread and its full event history as a .jsonl.zst thread file":
    "スレッドとその完全なイベント履歴を.jsonl.zstスレッドファイルとして保存する。",
  "Scaffold a plugin in ./bb-plugin-<name>; accepts @scope/bb-plugin-<name>":
    "./bb-plugin-<name>にプラグインをスキャフォールドする。@scope/bb-plugin-<name>を受け付ける",
  "Scope eligibility to this machine": "対象をこのマシンに限定",
  "Scope to mac, windows, or linux": "対象をmac、Windows、またはLinuxに限定",
  "Search an environment's files and directories":
    "環境のファイルとディレクトリを検索する",
  "Search every plugin the store lists: the plugins bundled with the app, the reserved bb-community marketplace catalog, and any third-party marketplace added on this host. The Marketplace column names the source; BB does not review bb-community or third-party listings":
    "ストアに掲載されているすべてのプラグインを検索する。アプリにバンドルされたプラグイン、予約済みのbb-communityマーケットプレイスカタログ、およびこのホストに追加されたサードパーティマーケットプレイスが対象。マーケットプレイス列にはソース名が表示される。BBはbb-communityやサードパーティの掲載内容をレビューしない",
  "Search project workspace files and directories":
    "プロジェクトのワークスペースファイルとディレクトリを検索する",
  "Search the skills.sh registry, or list what is trending with no query":
    "skills.shレジストリを検索する。クエリを指定しない場合は人気のスキルを一覧表示する",
  "Search threads and messages": "スレッドとメッセージを検索する",
  "Select an option value; repeat for multi-select answers":
    "オプション値を選択する。複数選択の回答では繰り返す",
  "Send a follow-up message to a thread":
    "スレッドにフォローアップメッセージを送信する",
  "Send and remove a queued message": "キュー内のメッセージの送信と削除",
  "Send input to a terminal session": "入力をターミナルセッションに送信する",
  "Send the message as the provider's /plan action so the agent proposes a plan for approval before executing":
    "プロバイダーの/planアクションとしてメッセージを送信し、エージェントが実行前に承認用のプランを提案するようにする",
  "Service tier id the provider lists for the model, such as default or fast (see `bb provider models`)":
    "プロバイダーがモデルに対して一覧表示するサービスティアID（デフォルトまたは高速など）（`bb provider models`を参照）",
  "Set a Settings → General preference": "「設定」→「一般」の設定を指定",
  "Set a UI preference; lists, maps and null take JSON":
    "UI設定を指定する。リスト、マップ、nullはJSONで受け取る",
  "Set a command shortcut; use 'disabled' to clear it":
    "コマンドのショートカットを設定する。「disabled」を指定すると解除できる",
  "Set an experiment value": "実験値を設定する",
  "Set an override for this project": "このプロジェクトの上書きを設定する",
  "Set the environment display name": "環境表示名を設定する",
  "Set the favicon color (red, orange, yellow, green, teal, blue, purple, pink, or default)":
    "ファビコンの色を設定します（赤、オレンジ、黄、緑、青緑、青、紫、ピンク、またはデフォルト）",
  "Set the favicon color in the same appearance update":
    "同じ外観更新でファビコンの色を設定する",
  "Set the grouped queued-message prefix":
    "グループ化されたキュー内のメッセージのプレフィックスを設定する",
  "Set the merge-base branch override":
    "マージベースブランチのオーバーライドを設定する",
  "Set the parent thread id": "親スレッドIDを設定する",
  "Set the project name": "プロジェクト名を設定する",
  "Set the service for a task (thread-title, commit-message, voice): automatic, off, or a service id":
    "タスクのサービス（スレッドタイトル、コミットメッセージ、音声）を設定します：自動、オフ、またはサービスID",
  "Set the sticky model applied on the thread's next turn":
    "スレッドの次のターンに適用されるスティッキーモデルを設定する",
  "Set the sticky reasoning level applied on the thread's next turn: low, medium, high, xhigh, max (provider-dependent)":
    "スレッドの次のターンに適用されるスティッキー推論レベルを設定します：low、medium、high、xhigh、max（プロバイダー依存）",
  "Set the thread title": "スレッドのタイトルを設定する",
  "Show a plugin's settings, or change them: config <id> set <key> <value> | config <id> unset <key>":
    "プラグインの設定を表示または変更する：config <id> set <key> <value> | config <id> unset <key>",
  "Show a terminal session": "ターミナルセッションを表示する",
  "Show an installed plugin's resolved source and history":
    "インストールされているプラグインの解決されたソースと履歴を表示する",
  "Show an interaction": "インタラクションを表示する",
  "Show background plugin updates and results retained for ten minutes; running jobs survive client disconnections, but not a server restart":
    "バックグラウンドのプラグイン更新と、10分間保持される結果を表示する。実行中のジョブはクライアント切断後も存続するが、サーバー再起動後は存続しない",
  "Show bb and provider CLI update status across machines":
    "マシン全体でbbおよびプロバイダーCLIの更新ステータスを表示する",
  "Show current context": "現在のコンテキストを表示",
  "Show each task's selection and every registered AI service":
    "各タスクの選択内容と登録されているすべてのAIサービスを表示する",
  "Show environment details": "環境の詳細を表示する",
  "Show execution machine details": "実行マシンの詳細を表示する",
  "Show iOS TestFlight and Android APK download links":
    "iOS TestFlightとAndroid APKのダウンロードリンクを表示する",
  "Show one UI preference": "1つのUI設定を表示する",
  "Show only archived threads": "アーカイブされたスレッドのみを表示",
  "Show only this thread ID, leaving out unknown or deleted IDs (repeatable, up to 200)":
    "不明なIDまたは削除されたIDを除外して、このスレッドIDのみを表示します（繰り返し可能、最大200）",
  "Show only threads outside sections": "セクション外のスレッドのみを表示",
  "Show or hide held-modifier shortcut hints":
    "修飾キーを押している間のショートカットヒントを表示または非表示にする",
  "Show or set whether each provider's finished turns collapse or stay flat (collapse, flat, or default)":
    "各プロバイダーの終了ターンを折りたたむか、そのまま表示するかを表示または設定する（collapse、flat、またはdefault）",
  "Show persisted panel tabs": "永続化されたパネルタブを表示する",
  "Show plugin safe mode, or turn it on or off. `on` stops every plugin you installed (official store plugins included) while plugins included with bb keep running; `off` restarts the ones that were enabled and exits 1 if any fail to start":
    "プラグインのセーフモードを表示、またはオン・オフする。`on`はインストールしたすべてのプラグイン（公式ストアのプラグインを含む）を停止するが、bbに同梱されたプラグインは実行を続ける。`off`は有効だったプラグインを再起動し、起動に失敗したものがあれば終了コード1で終了する",
  "Show project details": "プロジェクトの詳細を表示",
  "Show provider usage limits": "プロバイダーの使用制限を表示する",
  "Show registered provider CLI installation/update status":
    "登録されたプロバイダーCLIのインストール/更新ステータスを表示する",
  "Show registry metadata and the bounded file preview":
    "レジストリのメタデータと制限されたファイルのプレビューを表示する",
  "Show server-backed settings and feature state":
    "サーバーベースの設定と機能の状態を表示する",
  "Show the BB system overview and CLI guide; `bb guide commands [group]` lists every core command on one page":
    "BBシステムの概要とCLIガイドを表示する。`bb guide commands [group]`は、すべてのコアコマンドを1ページに一覧表示する。",
  "Show the active theme, or resolve a theme by id without activating it":
    "アクティブなテーマを表示するか、アクティブ化せずにIDによってテーマを解決する",
  "Show the first-run setup guide again":
    "初回実行セットアップガイドを再度表示する",
  "Show the latest recorded context window usage and available breakdown":
    "最新の記録されたコンテキストウィンドウの使用状況と利用可能な内訳を表示する。",
  "Show the new native tab": "新しいネイティブタブを表示する",
  "Show the server move in progress or the last completed move":
    "進行中のサーバー移動または最後に完了した移動を表示する",
  "Show this project's overrides and inherited global variables":
    "このプロジェクトのオーバーライドと継承されたグローバル変数を表示する",
  "Show thread details and pull request status":
    "スレッドの詳細とプルリクエストのステータスを表示する",
  "Show thread event log": "スレッドイベントログを表示",
  "Show whether bb can update itself and what is available":
    "bb自体を更新できるかどうか、および利用可能なものを表示する",
  "Show whether bb updates itself automatically, or turn it on or off. `on` checks every hour and restarts bb into a new version once no thread has run for 15 minutes; `off` stops checking and drops a waiting update":
    "bbが自動更新されるかどうかを表示する。`on`または`off`で切り替える。`on`は1時間ごとにチェックし、15分間スレッドが実行されないとbbを新しいバージョンで再起動する。`off`はチェックを停止し、待機中の更新を破棄する",
  "Show whether each machine has bb's built-in CLI skills installed":
    "各マシンにbbの組み込みCLIスキルがインストールされているかどうかを表示する",
  "Show whether the bb CLI is installed for use outside bb":
    "bb CLIがbbの外部で使用するためにインストールされているかどうかを表示する",
  "Skill-relative file path": "スキル相対ファイルパス",
  "Skip a waiting update until a newer version appears":
    "新しいバージョンが登場するまで待機中の更新をスキップする",
  "Skip confirmation prompt": "確認プロンプトをスキップする",
  "Skip confirmation prompts": "確認プロンプトをスキップする",
  "Skip dot-prefixed files and directories":
    "ドット接頭辞の付いたファイルとディレクトリをスキップする",
  "Skip the confirmation before abandoning a move that needs recovery":
    "回復が必要な移動を放棄する前に確認をスキップする",
  "Skip the confirmation prompt": "確認プロンプトをスキップする",
  "Skip the live catalog, reserved ids, GitHub, and npm registry lookups":
    "ライブカタログ、予約済みID、GitHub、およびnpmレジストリルックアップをスキップする。",
  "Skip this many rows": "この数の行をスキップする",
  "Skip this many threads": "この数のスレッドをスキップする",
  "Source browser ID from `bb browser import-sources`":
    "`bb browser import-sources`からのソースブラウザID",
  "Source machine ID": "ソースマシンID",
  "Source profile directory as printed by `bb browser import-sources`":
    "`bb browser import-sources`によって出力されるソースプロファイルディレクトリ",
  "Source thread for a fork": "フォークのソーススレッド",
  "Spawn a new thread; omitted execution flags use remembered project defaults, then the target provider catalog default":
    "新しいスレッドを生成する。省略された実行フラグは、プロジェクトの記憶済みデフォルト、次にターゲットプロバイダーカタログのデフォルトを使用する。",
  "Start background updates and return their job IDs":
    "バックグラウンド更新を開始し、ジョブIDを返す",
  "Start from sequence 0": "シーケンス0から開始",
  "Start from this output sequence (default: the current end for --contains or --regex, 0 otherwise)":
    "この出力シーケンスから開始します（デフォルト：--containsまたは--regexの場合は現在の終了、それ以外の場合は0）",
  "Start the install in the background and print its job; follow it with `bb plugin install-jobs`":
    "バックグラウンドでインストールを開始してジョブを出力する。`bb plugin install-jobs`で進捗を確認できる",
  "Stop automation and keep tabs open":
    "自動化を停止し、タブを開いたままにします",
  "Stop one background task without stopping the thread or its other tasks":
    "スレッドや他のタスクを停止せずに、1つのバックグラウンドタスクを停止する。",
  "Stop waiting after a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h); the command keeps running":
    "指定した秒数または単位付き期間（500ms、90s、5m、2h）が経過したら待機を停止する。コマンド自体は実行を続ける",
  "Stop waiting after a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h); the terminal keeps running":
    "指定した秒数または単位付き期間（500ms、90s、5m、2h）が経過したら待機を停止する。ターミナル自体は実行を続ける",
  "Stop work and release the loaded agent runtime":
    "作業を停止し、ロードされたエージェントランタイムを解放する。",
  "Suspend a provider-managed execution machine":
    "プロバイダー管理の実行マシンを一時停止する",
  "Switch a plugin that vendors types/ to the @get-bb/plugin-sdk npm package (default: cwd): pin the SDK where `bb plugin types` would, drop the tsconfig path map, delete the vendored declarations, and rewrite pre-rename @bb/plugin-sdk imports in the plugin's sources; prints the plan and asks first":
    "types/をベンダー提供するプラグインを@get-bb/plugin-sdk npmパッケージ（デフォルト：cwd）に切り替える。`bb plugin types`が使用する場所にSDKを固定し、tsconfigのパスマップを削除し、ベンダー提供の型宣言を削除して、プラグインのソース内にある名前変更前の@bb/plugin-sdkインポートを書き換える。計画を出力し、最初に確認する",
  "Switch to a built-in, custom, or plugin-contributed theme by id":
    "IDによって組み込みテーマ、カスタムテーマ、またはプラグイン提供のテーマに切り替える",
  "Sync a package-layout plugin's @get-bb/plugin-sdk surface to the running bb (default: cwd): repin the npm package (in dependencies when an entry imports an SDK subpath the build bundles from the plugin's own install, such as @get-bb/plugin-sdk/provider-bridge, since Git installs omit devDependencies; otherwise in devDependencies) and the declared type-only devDependencies of the packages bb shims at runtime (sonner, vaul, the portal radix families, ...); legacy vendored-layout plugins must migrate first":
    "パッケージレイアウトのプラグインの@get-bb/plugin-sdkサーフェスを、実行中のbb（デフォルト：cwd）に同期する。npmパッケージを再固定し（エントリがプラグイン自身のインストールからビルドされるSDKサブパスをインポートする場合はdependencies、それ以外はdevDependencies。GitインストールではdevDependenciesが省略されるため）、bbが実行時にシムするパッケージの型のみのdevDependencies（sonner、vaul、portal系Radixファミリーなど）も再固定する。従来のベンダーレイアウトのプラグインは先に移行する必要がある",
  "Take the bb CLI that bb installed off PATH":
    "bbがインストールしたbb CLIをPATHから外する",
  "Tally failed bb invocations recorded on this machine, most frequent first (records the command path, error code, and the unknown command or flag; never argument values)":
    "このマシンに記録された失敗したbb呼び出しを、頻度の高い順に集計する（コマンドパス、エラーコード、不明なコマンドまたはフラグを記録する。引数の値は記録しない）",
  "Target the current thread (from BB_THREAD_ID)":
    "現在のスレッドを対象にする（BB_THREAD_IDから）",
  "Terminal columns": "ターミナルの列数",
  "Terminal rows": "ターミナルの行数",
  "Terminal title": "ターミナルタイトル",
  "Terminal title (default: the command)":
    "ターミナルのタイトル（デフォルト：コマンド）",
  "Text to send": "送信するテキスト",
  "The form's answer as JSON, in the shape the plugin's form defines":
    "プラグインのフォームが定義する形式のJSONとしてのフォームの回答",
  "Thread ID. Inside a BB thread, omit it to target the current thread; a lone argument that is not a thread ID opens that file in the current thread":
    "スレッドID。BBスレッド内では、現在のスレッドを対象にする場合は省略する。スレッドIDではない単独の引数は、現在のスレッドでそのファイルを開く",
  "Thread ID. Omit inside a BB thread.":
    "スレッドID。BBスレッド内では省略する。",
  "Thread origin: fork": "スレッドの起点：フォーク",
  "Thread title": "スレッドタイトル",
  'Thread title; idle forks default to the numbered source title, e.g. "(1) foo"':
    "スレッドのタイトル。アイドル状態のフォークは、既定で番号付きのソースタイトル（例：「(1) foo」）になる",
  "Thread visibility: visible or hidden": "スレッドの可視性：表示または非表示",
  "Thread visibility: visible or hidden (a child inherits its parent)":
    "スレッドの可視性：表示または非表示（子は親を継承します）",
  "Thread-relative or absolute file path to open":
    "開くためのスレッドの相対または絶対ファイルパス",
  "Thread-scoped terminal": "スレッドスコープターミナル",
  "Timeout as a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h) (default: 1200s)":
    "タイムアウト（秒数、または500ms・90s・5m・2hなどの単位付き期間）。デフォルトは1200s",
  "Transcribe an audio file with BB's configured voice service":
    "BBに設定された音声サービスで音声ファイルを文字起こしする",
  "Turn a disabled marketplace back on: its plugins return to search and installs, and bb refreshes its catalog":
    "無効になったマーケットプレイスを再度有効にする。プラグインが検索とインストールに戻り、bbがカタログを更新する。",
  "Turn a marketplace off without forgetting it: bb stops refreshing its catalog and hides its plugins from search and installs. Installed plugins keep running. bb-official cannot be disabled":
    "マーケットプレイスを削除せずに無効にする。bbはカタログの更新を停止し、プラグインを検索とインストールから隠す。インストール済みプラグインは引き続き実行される。bb-officialは無効にできない",
  "Unarchive a thread": "スレッドのアーカイブを解除する",
  "Unlock even when the new server still answers at its address":
    "新しいサーバーがまだそのアドレスで応答している場合でもロックを解除する",
  "Unpin a thread": "スレッドのピン留めを解除する",
  "Update a project": "プロジェクトを更新する",
  "Update a project source": "プロジェクトソースを更新する",
  "Update a queued message's text, send time, or execution options in place":
    "キュー内のメッセージのテキスト、送信時間、実行オプションをその場で更新する",
  "Update a thread": "スレッドを更新する",
  "Update environment metadata": "環境メタデータを更新する",
  "Update every plugin with a compatible update":
    "互換性のある更新ですべてのプラグインを更新する",
  "Update once no thread is running instead of interrupting running threads":
    "実行中のスレッドを中断するのではなく、実行中のスレッドがなくなったら更新する",
  "Update one plugin, or all plugins with --all; waits for the server job by default":
    "1つのプラグイン、または--allですべてのプラグインを更新する。デフォルトではサーバージョブの完了を待つ",
  "Update without asking about running threads":
    "実行中のスレッドについて尋ねずに更新する",
  "Upload a file read from this CLI machine":
    "このCLIマシンから読み取ったファイルをアップロードする",
  "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)":
    "このCLIマシン上の絶対パスまたはfile: URLをアップロードするか、アップロード済み添付ファイルのパスを渡す（繰り返し可能）",
  "Upload and download server-managed project attachments":
    "サーバー管理のプロジェクト添付ファイルのアップロードとダウンロード",
  "Use the current thread": "現在のスレッドを使用する",
  "Visible controller name": "表示されるコントローラ名",
  "Voice input utilities": "音声入力ユーティリティ",
  "Wait for a terminal to exit or print text, then return its output and exit code":
    "ターミナルが終了するかテキストを出力するのを待ってから、その出力と終了コードを返す。",
  "Wait for a thread status or event (defaults to --status idle)":
    "スレッドのステータスまたはイベントを待機します（デフォルトは--statusアイドル）",
  "Wait until the terminal exits (the default)":
    "ターミナルが終了するまで待ちます（デフォルト）",
  "Wait until the thread log includes this event type":
    "スレッドログにこのイベントタイプが含まれるまで待ちます",
  "Wait until the thread reaches this status":
    "スレッドがこのステータスに達するまで待ちます",
  "Watch a plugin's sources: rebuild its frontend (unminified, for readable stack traces), host, and provider-bridge bundles when declared, then reload it on every change (Ctrl+C to stop)":
    "プラグインのソースを監視する。宣言されている場合はフロントエンド（スタックトレースを読めるよう最小化なし）、ホスト、プロバイダーブリッジの各バンドルを再ビルドし、変更のたびに再読み込みする（停止はCtrl+C）",
  "Where to write the file (default: ./<thread id>.jsonl.zst)":
    "ファイルを書き込む場所（デフォルト：./<thread id>.jsonl.zst）",
  "Which turn outcomes wake the parent thread: auto (every outcome), stuck (failed, interrupted, or blocked on an approval or question), or off":
    "どのターン結果で親スレッドを起こすか：auto（すべての結果）、stuck（失敗、中断、承認待ち、または質問待ち）、またはoff",
  "Why it is being retried, shown on the queued row":
    "再試行の理由（キュー内の行に表示）",
  "With --message, also print up to this many messages before and after it (0-20)":
    "--messageを指定した場合、その前後のメッセージを最大この数まで出力する（0〜20）",
  "Working directory for --machine or --host":
    "--machineまたは--hostの作業ディレクトリ",
  "Write a UTF-8 file": "UTF-8ファイルを書き込む",
  "Write private CDP connection JSON to a new local file":
    "プライベートCDP接続JSONを新しいローカルファイルに書き込みます",
  "Write the archive to this file": "アーカイブをこのファイルに書き込みます",
  "Zero-based result page": "0始まりの結果ページ",
};
