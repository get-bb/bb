export const jaStrings: Readonly<Record<string, string>> = {
  "Acquire exclusive, expiring control of selected tabs":
    "選択したタブの排他的で期限付きのコントロールを取得します",
  "Action: install or update": "アクション: インストールまたは更新",
  "Add a marketplace from an https manifest URL, git:<url>[@<ref>], or path:<directory> (validates and caches the catalog; installs nothing)":
    "https マニフェスト URL、git:<url>[@<ref>]、または path:<directory> からマーケットプレイスを追加します (カタログを検証してキャッシュします。何もインストールしません)。",
  "Add a source to a project": "プロジェクトにソースを追加する",
  "Add an existing folder that every thread of the project can read and write":
    "プロジェクトのすべてのスレッドが読み書きできる既存のフォルダーを追加します。",
  "Add local-network (listens on this computer's LAN addresses) or direct with your own URL":
    "ローカルネットワーク (このコンピュータの LAN アドレスでリッスン) を追加するか、独自の URL を使用して直接追加します",
  "Address machines and apps use to reach the new server (direct-address setups)":
    "新しいサーバーにアクセスするためにマシンとアプリが使用するアドレス (直接アドレス設定)",
  "After inspection, acknowledge interrupted hooks and retry failed cleanup (Linux and macOS; same-user cwd and mapped-file guard; inspect other users separately)":
    "検査後、中断されたフックを確認し、失敗したクリーンアップを再試行します (Linux および macOS、同じユーザーの cwd およびマップされたファイル ガード、他のユーザーを個別に検査します)",
  "Alias for --machine": "--machineのエイリアス",
  "Answer a plugin form (a plugin's request or a provider's plugin-defined request) with a JSON value":
    "プラグイン フォーム (プラグインのリクエストまたはプロバイダーのプラグイン定義のリクエスト) に JSON 値で応答します。",
  "Answer a user-question interaction": "ユーザーとの質問のやり取りに答える",
  "Approve a command, file-change, or plan interaction for this turn":
    "このターンのコマンド、ファイル変更、またはインタラクションの計画を承認する",
  "Archive a thread": "スレッドをアーカイブする",
  "Archive every active thread in an environment":
    "環境内のすべてのアクティブなスレッドをアーカイブする",
  "Archive/delete this thread with its lifecycle owner":
    "このスレッドをライフサイクル所有者とともにアーカイブ/削除します",
  "Ask the provider to clear the thread's Goal":
    "プロバイダーにスレッドの目標をクリアするよう依頼する",
  "Ask the provider to exit the active Plan mode":
    "プロバイダーにアクティブなプラン モードを終了するよう依頼します。",
  "At most this many rows, oldest first (default 200)":
    "最大でこの数の行、最も古いものから順 (デフォルトは 200)",
  "At most this many threads (default 200)":
    "最大でこの数のスレッド (デフォルトは 200)",
  "Attach after creating": "作成後に添付する",
  "Attach to a running terminal session":
    "実行中のターミナルセッションに接続します",
  "Audio MIME type": "オーディオ MIME タイプ",
  "Base branch or ref; a named branch uses origin/<name> unless local has commits it lacks (use refs/heads/<name> to force local)":
    "ベースブランチまたは参照。名前付きブランチは、ローカルに不足しているコミットがない限り、origin/<name> を使用します (ローカルを強制するには refs/heads/<name> を使用します)",
  "Bound each output poll to N bytes":
    "各出力ポーリングを N バイトにバインドする",
  "Bound each output poll to N chunks":
    "各出力ポーリングを N 個のチャンクにバインドします",
  "Bound output to the latest N bytes": "最新の N バイトにバインドされた出力",
  "Bound output to the latest N chunks":
    "最新の N 個のチャンクにバインドされた出力",
  "Branch-name filter": "ブランチ名フィルター",
  "Browser host ID": "ブラウザのホストID",
  "Bypass the latest-version cache": "最新バージョンのキャッシュをバイパスする",
  "Call a plugin RPC method with server-side schema validation":
    "サーバー側のスキーマ検証を使用してプラグイン RPC メソッドを呼び出す",
  "Cancel a plugin install. A queued install is dropped; a running install stops its current download or build and leaves nothing installed, unless it has already started registering the plugin, in which case it finishes":
    "プラグインのインストールをキャンセルします。キューに入れられたインストールは削除されます。実行中のインストールでは、現在のダウンロードまたはビルドが停止され、プラグインの登録がすでに開始されている場合を除き、何もインストールされません。プラグインの登録が開始されている場合は終了します。",
  "Cancel the server move before the switch starts, or abandon a move that needs recovery":
    "切り替えが開始される前にサーバーの移動をキャンセルするか、回復が必要な移動を中止します。",
  "Change one plugin's saved version range and install the newest compatible release it admits; bb refuses ranges that would downgrade":
    "1 つのプラグインの保存されたバージョン範囲を変更し、それが認める最新の互換性のあるリリースをインストールします。 bb はダウングレードする範囲を拒否します",
  "Change when it sends: an ISO 8601 timestamp (2026-08-25T09:00) or a duration from now (30s, 10m, 2h, 7d); the message text is optional":
    "送信時に変更: ISO 8601 タイムスタンプ (2026-08-25T09:00) または今からの期間 (30 秒、10 分、2 時間、7 日)。メッセージテキストはオプションです",
  "Check a plugin directory (default: cwd) against the public marketplace's listing rules — manifest, id, bbMarketplace category and screenshots, icon, PLUGIN_OVERVIEW.md, keywords, release tag, GitHub topic or npm tarball, and the live catalog — then print the exact steps to get listed. Listing is self-service: add the bb-plugin topic (GitHub) or keyword (npm), then push a semver tag or npm publish. Never pushes, tags, or publishes":
    "パブリック マーケットプレイスのリスト ルール (マニフェスト、ID、bbMarketplace カテゴリとスクリーンショット、アイコン、PLUGIN_OVERVIEW.md、キーワード、リリース タグ、GitHub トピックまたは npm tarball、ライブ カタログ) に対してプラグイン ディレクトリ (デフォルト: cwd) をチェックし、リストに掲載されるための正確な手順を出力します。リストはセルフサービスです。bb-plugin トピック (GitHub) またはキーワード (npm) を追加し、semver タグまたは npm public をプッシュします。プッシュ、タグ付け、公開はしないでください",
  "Check as a GitHub repository or an npm package (default: github when the repo has a github.com remote, else npm)":
    "GitHub リポジトリまたは npm パッケージとしてチェックします (デフォルト: リポジトリに github.com リモートがある場合は github、それ以外の場合は npm)",
  "Check installed plugins for compatible updates":
    "インストールされているプラグインに互換性のあるアップデートがあるかどうかを確認する",
  "Check the running and latest BB versions":
    "実行中の BB バージョンと最新の BB バージョンを確認する",
  "Choose a value for an option the provider's model lists (see bb provider models); use true or false for an on/off option (repeatable)":
    "プロバイダーのモデルがリストするオプションの値を選択します (bb プロバイダー モデルを参照)。オン/オフ オプションに true または false を使用します (繰り返し可能)",
  "Choose a value for an option, applied on the next turn (repeatable)":
    "オプションの値を選択し、次のターンに適用します (繰り返し可能)",
  "Choose which plugin AI service writes thread titles, commit messages, and voice transcripts":
    "スレッド タイトル、コミット メッセージ、および音声トランスクリプトを書き込むプラグイン AI サービスを選択します",
  "Clean up an unused provider-managed environment":
    "使用されていないプロバイダー管理環境をクリーンアップする",
  "Clear model context for an idle or failed thread":
    "アイドル状態または失敗したスレッドのモデル コンテキストをクリアする",
  "Clear the environment display name": "環境表示名をクリアします",
  "Clear the merge-base branch override":
    "マージベースブランチのオーバーライドをクリアする",
  "Clear the parent thread id": "親スレッドIDをクリアする",
  "Clone the project's Git remote on the machine":
    "マシン上でプロジェクトの Git リモートのクローンを作成します",
  "Close a native tab": "ネイティブタブを閉じる",
  "Close a terminal session": "ターミナルセッションを閉じる",
  "Comma-separated expected grouped-prefix ids":
    "カンマ区切りの予期されるグループ化プレフィックス ID",
  "Command to run instead of an interactive shell":
    "対話型シェルの代わりに実行するコマンド",
  "Commit changes in an environment": "環境内の変更をコミットする",
  "Compact the idle thread's context first, then send this message when compaction finishes":
    "最初にアイドル状態のスレッドのコンテキストを圧縮し、圧縮が完了したらこのメッセージを送信します",
  "Compatibility notice for removed machine join codes":
    "削除されたマシン結合コードの互換性に関する通知",
  "Compile the plugin into dist/: the bb.server backend bundle (server.js, server.meta.json), plus, when declared, the bb.app frontend bundle (app.js, chunks/ for dynamic imports, app.css, app.meta.json) and the self-contained bb.host daemon bundle (host.js, host.js.map, host.meta.json) — which carries the plugin's host RPC entry, its provider bridge, or both; each *.meta.json stamps SDK/identity metadata; no server required":
    "プラグインを dist/ にコンパイルします。 bb.server バックエンド バンドル (server.js、server.meta.json)、さらに、宣言された場合は bb.app フロントエンド バンドル (app.js、動的インポート用の chunks/、app.css、app.meta.json)、およびプラグインのホストを運ぶ自己完結型 bb.host デーモン バンドル (host.js、host.js.map、host.meta.json) です。 RPC エントリ、そのプロバイダー ブリッジ、またはその両方。各 *.meta.json は SDK/アイデンティティ メタデータをスタンプします。サーバーは必要ありません",
  "Configure global or project machine environment variables":
    "グローバルまたはプロジェクトマシンの環境変数を構成する",
  "Confining root path": "ルートパスの制限",
  "Confirm deleting a thread with child threads":
    "子スレッドを含むスレッドの削除を確認する",
  "Consume the bootstrap bundle from an environment variable":
    "環境変数からブートストラップ バンドルを使用する",
  "Continue from an earlier page": "前のページからの続き",
  "Control an open thread pane in connected BB apps":
    "接続されている BB アプリで開いているスレッド ペインを制御する",
  "Copy signed-in cookies from an installed browser into the BB browser":
    "サインイン済みの Cookie を、インストールされているブラウザから BB ブラウザにコピーします。",
  "Count children of this thread, or 'none' for threads with no parent":
    "このスレッドの子をカウントするか、親のないスレッドの場合は「なし」をカウントします。",
  "Count threads in this project": "このプロジェクトのスレッドを数える",
  "Count threads in this status: 'pending' or 'idle' or 'starting' or 'active' or 'stopping' or 'error'":
    "このステータスのスレッドをカウントします: 「保留中」、「アイドル」、「開始中」、「アクティブ」、「停止中」、または「エラー」",
  "Count threads running on this provider":
    "このプロバイダーで実行されているスレッドの数",
  "Count threads whose environment is on this machine":
    "このマシン上に環境があるスレッドを数える",
  "Count threads without listing them; excludes archived and hidden threads":
    "スレッドをリストせずにカウントします。アーカイブされたスレッドと非表示のスレッドを除外します",
  "Create a directory": "ディレクトリを作成する",
  "Create a fresh environment of the given kind (personal or worktree)":
    "特定の種類の新しい環境 (個人またはワークツリー) を作成します。",
  "Create a machine using an installed provider":
    "インストールされているプロバイダーを使用してマシンを作成する",
  "Create a project": "プロジェクトを作成する",
  "Create a queued message with text and attachments":
    "テキストと添付ファイルを含むキューに入れられたメッセージを作成する",
  "Create a tab in the BB browser profile":
    "BB ブラウザ プロファイルにタブを作成する",
  "Create a terminal session in exactly one scope":
    "1 つのスコープ内でターミナル セッションを作成する",
  "Create a thread section": "スレッドセクションを作成する",
  "Create an environment before any thread; you hold it until you delete it":
    "スレッドの前に環境を作成します。削除するまで保持します",
  "Create missing parent directories": "不足している親ディレクトリを作成する",
  "Create the terminal with this ID (term_ plus 10 characters); fails if the ID exists":
    "この ID (term_ プラス 10 文字) で端末を作成します。 ID が存在する場合は失敗します",
  "Create the thread in Pinned": "ピン留めでスレッドを作成する",
  "Create the thread in a section": "セクション内にスレッドを作成する",
  "Create the thread on a new machine from this machine provider":
    "このマシンプロバイダーから新しいマシン上にスレッドを作成します",
  "Current group-boundary message id": "現在のグループ境界メッセージ ID",
  "Current tab revision": "現在のタブのリビジョン",
  "Data directory of the imported server (default: BB_DATA_DIR or ~/.bb)":
    "インポートされたサーバーのデータ ディレクトリ (デフォルト: BB_DATA_DIR または ~/.bb)",
  "Data directory of the old server copy (default: BB_DATA_DIR or ~/.bb)":
    "古いサーバーのコピーのデータ ディレクトリ (デフォルト: BB_DATA_DIR または ~/.bb)",
  "Data directory the server moved away from (default: BB_DATA_DIR or ~/.bb)":
    "サーバーが移動したデータ ディレクトリ (デフォルト: BB_DATA_DIR または ~/.bb)",
  "Data directory to import into (default: BB_DATA_DIR or ~/.bb)":
    "インポート先のデータ ディレクトリ (デフォルト: BB_DATA_DIR または ~/.bb)",
  "Delete a project and all its threads":
    "プロジェクトとそのすべてのスレッドを削除する",
  "Delete a project source": "プロジェクトソースを削除する",
  "Delete a queued message": "キューに入れられたメッセージを削除する",
  "Delete a thread permanently": "スレッドを完全に削除する",
  "Delete a thread section and remove its thread assignments":
    "スレッドセクションを削除し、そのスレッド割り当てを削除します。",
  "Delete an editable user-owned skill":
    "編集可能なユーザー所有のスキルを削除する",
  "Delete cached plugin versions that no installed plugin uses, such as versions left by earlier bb releases, rolled-back updates, or interrupted operations, and unrecorded cache directories. Updates and removals already delete what they replace. Never touches a version an installed plugin runs or a local path source":
    "以前の bb リリース、ロールバックされた更新、または中断された操作によって残されたバージョン、および未記録のキャッシュ ディレクトリなど、インストールされているプラグインが使用していないキャッシュされたプラグイン バージョンを削除します。更新と削除では、置き換えられるものはすでに削除されています。インストールされているプラグインが実行されているバージョンやローカル パス ソースには決して触れないでください",
  "Delete the old server copy left by a move (does not call a server)":
    "移動によって残った古いサーバーのコピーを削除します (サーバーを呼び出しません)。",
  "Delete the recorded failures": "記録された失敗を削除する",
  "Delivery mode: auto or steer": "配信モード: 自動またはステア",
  "Deny a command, file-change, plan, or permission interaction":
    "コマンド、ファイル変更、計画、または権限の操作を拒否する",
  "Describe this variable": "この変数について説明してください",
  "Desktop connection generation": "デスクトップ接続の生成",
  "Desktop window instance ID": "デスクトップウィンドウのインスタンスID",
  "Destination path on this CLI machine": "この CLI マシン上の宛先パス",
  "Destination path override for --clone": "--clone の宛先パスのオーバーライド",
  "Disable a provider without uninstalling its CLI or disabling its plugin":
    "CLIをアンインストールしたりプラグインを無効にしたりせずにプロバイダを無効にする",
  "Disable an installed plugin (its code is unloaded)":
    "インストールされているプラグインを無効にする (コードはアンロードされる)",
  "Discover reasoning for this model": "このモデルの推論を理解する",
  "Dispatch at an ISO 8601 timestamp (2026-08-25T09:00) or a duration from now (30s, 10m, 2h, 7d)":
    "ISO 8601 タイムスタンプ (2026-08-25T09:00) または今からの期間 (30 秒、10 分、2 時間、7 日) で送信します。",
  "Download an attachment to this CLI machine":
    "この CLI マシンに添付ファイルをダウンロードする",
  "Download the available bb update and restart bb into it":
    "利用可能な bb アップデートをダウンロードし、bb を再起動します。",
  "Drop a choice that has not been applied yet (repeatable)":
    "まだ適用されていない選択肢を削除します (繰り返し可能)",
  "Edit the message at this event sequence (default: the latest editable message)":
    "このイベント シーケンスでメッセージを編集します (デフォルト: 最新の編集可能なメッセージ)",
  "Enable a provider and its supplying plugin if needed":
    "必要に応じて、プロバイダーとその提供プラグインを有効にします",
  "Enable an installed plugin": "インストールされているプラグインを有効にする",
  "Enroll this machine using a private bootstrap bundle":
    "プライベート ブートストラップ バンドルを使用してこのマシンを登録する",
  "Entry names or root-relative paths (using /) to skip instead of the default set":
    "デフォルトのセットの代わりにスキップするエントリ名またはルート相対パス (/ を使用)",
  "Environment display name": "環境表示名",
  "Environment provider; defaults to worktree (personal workspace for the personal project)":
    "環境プロバイダー。デフォルトはワークツリー (個人プロジェクトの個人ワークスペース)",
  "Environment whose machine providers should be used":
    "マシンプロバイダーを使用する環境",
  "Environment workspace (mutually exclusive with machine)":
    "環境ワークスペース (マシンと相互に排他的)",
  "Environment-scoped terminal": "環境スコープの端末",
  "Execution machine ID or unambiguous name": "実行マシン ID または明確な名前",
  "Existing environment ID or unmanaged workspace path":
    "既存の環境 ID または管理対象外のワークスペース パス",
  "Experimental built-in desktop browser control":
    "実験的な組み込みデスクトップ ブラウザ コントロール",
  "Export the bb server's data to an archive":
    "bbサーバーのデータをアーカイブにエクスポートします",
  "Fetch fresh usage instead of a cached result":
    "キャッシュされた結果の代わりに新しい使用状況を取得する",
  "File content": "ファイルの内容",
  "File path on this CLI machine (not the thread execution host)":
    "この CLI マシン上のファイル パス (スレッド実行ホストではない)",
  "Filename stored in attachment metadata":
    "添付ファイルのメタデータに保存されるファイル名",
  "Filter by environment ID": "環境 ID によるフィルター",
  "Filter by exact method name": "正確なメソッド名でフィルタリングする",
  "Filter by machine ID or active machine name":
    "マシン ID またはアクティブなマシン名によるフィルター",
  "Filter by parent thread ID": "親スレッド ID によるフィルター",
  "Filter by project ID (defaults to all projects)":
    "プロジェクト ID によるフィルター (デフォルトはすべてのプロジェクト)",
  "Filter by thread section ID": "スレッドセクションIDによるフィルター",
  "Filter to rows one plugin is holding: plugin:<plugin-id>":
    "1 つのプラグインが保持している行にフィルターします: plugin:<plugin-id>",
  "Find git repositories used recently on a machine":
    "マシン上で最近使用された Git リポジトリを検索する",
  "Finish removing a disconnected machine whose environment cleanup failed, leaving its files on disk":
    "環境のクリーンアップが失敗し、ファイルがディスク上に残った、切断されたマシンの削除を完了します",
  "Forget a marketplace. bb-official and bb-community cannot be removed. Installed plugins keep their direct sources":
    "マーケットプレイスのことは忘れてください。 bb-official と bb-community は削除できません。インストールされたプラグインは直接のソースを保持します",
  "Fork a thread at its tip or a source event sequence":
    "スレッドの先端またはソースイベントシーケンスでスレッドをフォークする",
  "Fork after the source turn containing this event sequence":
    "このイベント シーケンスを含むソース ターン後のフォーク",
  "Fuzzy file query": "ファジーファイルクエリ",
  "Fuzzy path query": "ファジーパスクエリ",
  "Generate a new token, invalidating the old one":
    "新しいトークンを生成し、古いトークンを無効化します",
  "Get the final output of a thread": "スレッドの最終出力を取得する",
  "Git remote URL override for --clone":
    "--clone の Git リモート URL オーバーライド",
  "Give every sweep item that needs recovery a fresh retry budget; they run on the next sweep":
    "回復が必要なすべてのスイープ項目に新しい再試行予算を与えます。次のスイープで実行されます",
  "Grant a permission interaction": "権限の付与インタラクション",
  "Grant scope: turn or session": "付与範囲: ターンまたはセッション",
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
    "永続マシンと一緒に使い捨てのプロバイダー サンドボックスを含める",
  "Include files": "インクルードファイル",
  "Include hidden threads": "隠しスレッドを含める",
  "Include the personal project": "個人的なプロジェクトを含める",
  "Initial HTTP(S) URL; defaults to about:blank":
    "初期 HTTP(S) URL。デフォルトは about:blank です",
  "Initial prompt for the thread (required unless --prompt-file is given)":
    "スレッドの最初のプロンプト (--prompt-file が指定されない限り必須)",
  "Initial terminal columns (default: 200)": "初期端子列 (デフォルト: 200)",
  "Initial terminal rows (default: 50)": "初期端子行 (デフォルト: 50)",
  "Inspect and apply bb and provider CLI updates":
    "bb およびプロバイダー CLI の更新を検査して適用する",
  "Inspect and apply in-app updates to bb itself":
    "アプリ内アップデートを検査し、BB 自体に適用します",
  "Inspect and install provider CLIs on a machine":
    "プロバイダー CLI を検査してマシンにインストールする",
  "Inspect and manage projects": "プロジェクトの検査と管理",
  "Inspect and operate on first-class environments":
    "最高級の環境での検査と運用",
  "Inspect and resolve thread interactions":
    "スレッドの相互作用を検査して解決する",
  "Inspect and update BB settings": "BB 設定の検査と更新",
  "Inspect and update persisted thread panel tabs":
    "永続化されたスレッドのパネルタブを検査して更新する",
  "Inspect discoverable plugin RPC methods":
    "検出可能なプラグインの RPC メソッドを検査する",
  "Inspect execution machines": "実行マシンを検査する",
  "Inspect local bb CLI diagnostics": "ローカル bb CLI 診断を検査する",
  "Inspect skills.sh registry entries":
    "skill.sh レジストリ エントリを検査する",
  "Install a canonical skills.sh entry into bb user skills":
    "正規の skill.sh エントリを bb ユーザー スキルにインストールします。",
  "Install a catalog entry by name or <entry>@<marketplace>, a Git repository URL, a local path, builtin:<name>, git:<url>[@<ref|semver-range>], or npm:<name>@<version>. A catalog entry from bb-community or a third-party marketplace is not reviewed by BB, so its confirmation names the marketplace, the author, and the exact resolved source (managed sources validate engines ranges and build artifacts; bundled plugin ids are reserved)":
    "カタログ エントリを名前または <entry>@<marketplace>、Git リポジトリ URL、ローカル パス、builtin:<name>、git:<url>[@<ref|semver-range>]、または npm:<name>@<version> でインストールします。 bb-community またはサードパーティ マーケットプレイスからのカタログ エントリは BB によってレビューされないため、その確認では、マーケットプレイス、作成者、および正確に解決されたソースが名前付けされます (管理されたソースはエンジンの範囲を検証し、アーティファクトをビルドします。バンドルされたプラグイン ID は予約されています)。",
  "Install an export into a local data directory (does not call a server)":
    "エクスポートをローカル データ ディレクトリにインストールします (サーバーを呼び出しません)。",
  "Install bb's built-in CLI skills into ~/.agents/skills and ~/.claude/skills on a machine":
    "bb の組み込み CLI スキルをマシン上の ~/.agents/skills および ~/.claude/skills にインストールします。",
  "Install one plugin directory of a multi-plugin git:/path: repository":
    "マルチプラグイン git:/path: リポジトリの 1 つのプラグイン ディレクトリをインストールします",
  "Install or update a registered provider CLI by provider ID":
    "プロバイダー ID による登録済みプロバイダー CLI のインストールまたは更新",
  "Install the .bb/plugins.json entry with this name (git:/path: repositories)":
    "この名前で .bb/plugins.json エントリをインストールします (git:/path: repositories)",
  "Install the bb CLI for use outside bb, on the computer that runs the bb server":
    "bb サーバーを実行するコンピューターに、bb の外部で使用する bb CLI をインストールします。",
  "JSON array of tab descriptors": "タブ記述子の JSON 配列",
  "JSON value for an --environment-provider that declares inputs (`bb environment providers --json` shows the schema)":
    "入力を宣言する --environment-provider の JSON 値 (`bb environment providers --json` はスキーマを示します)",
  "Keep this computer connected as a machine with a background service after its server moved away":
    "サーバーが移動された後も、このコンピュータをバックグラウンド サービスを備えたマシンとして接続したままにします",
  "Lease duration; defaults to five minutes, maximum thirty":
    "リース期間。デフォルトは 5 分、最大 30 分",
  "Let an old server copy left by a move start again (does not call a server)":
    "移動によって残された古いサーバーのコピーを再び開始します (サーバーを呼び出しません)",
  "Let bb account and bb connect start from an imported server copy (does not call a server)":
    "bb アカウントと bb 接続をインポートされたサーバー コピーから開始します (サーバーは呼び出しません)。",
  "Limit to one machine": "1台のマシンに制限する",
  "Line number to focus": "フォーカスする行番号",
  "Link the bb CLI into a folder on PATH":
    "bb CLI を PATH 上のフォルダーにリンクします。",
  "List a project's folders on a machine: the main folder first, then the extra folders (--json lists the extra folders only)":
    "マシン上のプロジェクトのフォルダーを一覧表示します。最初にメイン フォルダー、次に追加のフォルダーを表示します (--json は追加のフォルダーのみを一覧表示します)。",
  "List a project's prompt history": "プロジェクトのプロンプト履歴をリストする",
  "List a ready environment's git repositories: its main folder, extra folders, and repos found inside them":
    "準備が整った環境の Git リポジトリ (メイン フォルダ、追加フォルダ、およびその中にあるリポジトリ) を一覧表示します。",
  "List a thread's native browser tabs":
    "スレッドのネイティブ ブラウザ タブを一覧表示する",
  "List a thread's prompt history": "スレッドのプロンプト履歴をリストする",
  "List a thread's running background tasks":
    "スレッドで実行中のバックグラウンド タスクを一覧表示する",
  "List and stop the background commands and agents running in a thread":
    "スレッド内で実行されているバックグラウンド コマンドとエージェントを一覧表示して停止する",
  "List available models for a provider":
    "プロバイダーで利用可能なモデルをリストする",
  "List available providers": "利用可能なプロバイダーをリストする",
  "List background sweep items that keep failing, including those that need recovery":
    "回復が必要なものも含め、失敗し続けるバックグラウンド スイープ項目をリストします。",
  "List branches available for a project source":
    "プロジェクトソースで利用可能なブランチをリストする",
  "List browsers on the desktop host whose cookies can be imported":
    "Cookie をインポートできるデスクトップホスト上のブラウザをリストします。",
  "List built-in and custom themes and the active palette":
    "組み込みテーマとカスタムテーマ、アクティブなパレットをリストします。",
  "List connected desktop windows on a host":
    "ホスト上で接続されているデスクトップ ウィンドウを一覧表示する",
  "List effective keybindings and overrides":
    "効果的なキーバインドとオーバーライドをリストする",
  "List environments, including destroyed ones when requested":
    "要求に応じて破壊された環境も含めて環境をリストします。",
  "List every UI preference with its value and revision":
    "すべての UI 設定をその値とリビジョンとともにリストします。",
  "List execution machines": "実行マシンのリストを表示する",
  "List files in a project workspace":
    "プロジェクトワークスペース内のファイルをリストする",
  "List files included in an installed skill":
    "インストールされたスキルに含まれるファイルを一覧表示する",
  "List installed and discovered skills":
    "インストールおよび検出されたスキルの一覧表示",
  "List installed machine providers":
    "インストールされているマシンプロバイダーをリストする",
  "List installed plugins and their status":
    "インストールされているプラグインとそのステータスを一覧表示します",
  "List interactions for a thread": "スレッドのインタラクションをリストする",
  "List matching files and directories":
    "一致するファイルとディレクトリをリストする",
  "List plugin installs that are queued or running, and those that finished in the last ten minutes. Installs run one at a time on the server and continue when the CLI or app disconnects":
    "キューに入れられているか実行中のプラグインのインストールと、過去 10 分間に完了したプラグインのインストールを一覧表示します。インストールはサーバー上で一度に 1 つずつ実行され、CLI またはアプリが切断されても続行されます。",
  "List projects": "プロジェクトの一覧表示",
  "List prompt history across threads and projects":
    "スレッドおよびプロジェクト全体のプロンプト履歴をリストする",
  "List prompt history newest first":
    "プロンプト履歴を新しいものから順にリストします",
  "List provider commands and skills available to a project":
    "プロジェクトで使用できるプロバイダーのコマンドとスキルをリストします。",
  "List queued messages; omit the thread to list every one":
    "キューに入れられたメッセージをリストします。スレッドを省略してすべてをリストします",
  "List registered environment providers":
    "登録されている環境プロバイダーをリストする",
  "List routes in order with their status and address":
    "ルートをステータスとアドレスとともに順番にリストします",
  "List structurally eligible providers for this project":
    "このプロジェクトに対して構造的に適格なプロバイダーをリストします",
  "List terminal sessions in exactly one scope":
    "正確に 1 つのスコープ内のターミナル セッションを一覧表示する",
  "List the marketplaces bb reads catalogs from":
    "bb がカタログを読み取るマーケットプレイスのリストを表示します",
  "List the session options the thread's agent reports, or choose values applied on the thread's next turn":
    "スレッドのエージェントが報告するセッション オプションをリストするか、スレッドの次のターンに適用される値を選択します",
  "List the slash commands the thread's agent has advertised":
    "スレッドのエージェントがアドバタイズしたスラッシュ コマンドをリストします。",
  "List thread sections": "スレッドセクションをリストする",
  "List threads": "スレッドの一覧表示",
  "List what would be deleted without deleting it":
    "削除せずに削除されるものをリストします",
  "List, add or remove, and order the routes devices use to reach this server":
    "デバイスがこのサーバーに到達するために使用するルートを一覧表示、追加または削除し、順序付けします。",
  "List, inspect, edit, install, and remove skills":
    "スキルの一覧表示、検査、編集、インストール、および削除",
  "Local SKILL.md to upload": "アップロードするローカル SKILL.md",
  "Local path source": "ローカルパスソース",
  "MIME type (inferred from filename by default)":
    "MIME タイプ (デフォルトではファイル名から推測)",
  "Machine ID": "マシンID",
  "Machine ID or name that should run the server":
    "サーバーを実行するマシン ID または名前",
  "Machine provider ID": "マシンプロバイダーID",
  "Machine to create it on; defaults to the project's default checkout machine":
    "作成するマシン。デフォルトはプロジェクトのデフォルトのチェックアウト マシンです",
  "Machine to install onto (repeatable, defaults to every connected persistent machine)":
    "インストール先のマシン (反復可能、デフォルトは接続されているすべての永続マシン)",
  "Machine to report on (repeatable, defaults to every persistent machine)":
    "レポート対象のマシン (反復可能、デフォルトはすべての永続マシン)",
  "Machine to scan": "スキャンするマシン",
  "Machine whose checkout gets the folder (default: this machine)":
    "チェックアウトがフォルダーを取得するマシン (デフォルト: このマシン)",
  "Machine whose checkout has the folder (default: this machine)":
    "チェックアウトにフォルダーがあるマシン (デフォルト: このマシン)",
  "Machine whose checkout loses the folder (default: this machine)":
    "チェックアウトでフォルダーが失われたマシン (デフォルト: このマシン)",
  "Machine whose checkout to read (default: this machine)":
    "チェックアウトを読み取るマシン (デフォルト: このマシン)",
  "Machine whose provider usage should be shown":
    "プロバイダーの使用状況を表示する必要があるマシン",
  "Machine whose providers should be used": "プロバイダーを使用するマシン",
  "Machine-scoped terminal": "マシンスコープの端末",
  "Manage BB plugins": "BB プラグインの管理",
  "Manage extra folders every thread of a project can read and write on a machine":
    "プロジェクトのすべてのスレッドがマシン上で読み書きできる追加のフォルダーを管理する",
  "Manage how devices reach the bb server, and move, export, or import it":
    "デバイスが bb サーバーに到達する方法と、bb サーバーを移動、エクスポート、またはインポートする方法を管理します",
  "Manage keyboard settings and shortcut overrides":
    "キーボード設定とショートカットの上書きを管理する",
  "Manage project sources": "プロジェクトソースを管理する",
  "Manage providers and inspect their models":
    "プロバイダーを管理し、そのモデルを検査する",
  "Manage queued thread messages":
    "キューに入れられたスレッドメッセージを管理する",
  "Manage server-synced UI preferences such as sidebar layout and navigation":
    "サイドバーのレイアウトやナビゲーションなど、サーバーと同期された UI 設定を管理する",
  "Manage terminal sessions across threads, environments, and machines":
    "スレッド、環境、マシン全体でターミナル セッションを管理する",
  "Manage the app favicon color without changing the theme":
    "テーマを変更せずにアプリのファビコンの色を管理する",
  "Manage the app theme and favicon color":
    "アプリのテーマとファビコンの色を管理する",
  "Manage the plugin marketplaces bb reads catalogs from":
    "プラグイン マーケットプレイスを管理します。bb はカタログを読み取ります。",
  "Manage thread sections": "スレッドセクションの管理",
  "Manage threads": "スレッドを管理する",
  "Mark a thread read": "スレッドを既読としてマークする",
  "Mark a thread unread": "スレッドを未読としてマークする",
  "Mark the last update result as seen":
    "前回の更新結果を既知としてマークします",
  "Mark the new source as default": "新しいソースをデフォルトとしてマークする",
  "Mark this source as default": "このソースをデフォルトとしてマークする",
  "Maximum branches": "最大分岐数",
  "Maximum entries": "最大エントリ数",
  "Maximum entries to print: events for json (oldest first, default 100); user-message turns for minimal/verbose (newest first, default 20, max 100)":
    "印刷する最大エントリ: json のイベント (古い順、デフォルトは 100)。ユーザーメッセージは最小限/詳細に変わります（新しい順、デフォルトは 20、最大 100）",
  "Maximum entries to return": "返される最大エントリ数",
  "Maximum files": "最大ファイル数",
  "Maximum history entries": "履歴エントリの最大数",
  "Maximum paths": "最大パス数",
  "Maximum results per group (1-50)": "グループごとの最大結果 (1 ～ 50)",
  "Message mode: steer (default), queue, or auto (steer a live turn, else start one)":
    "メッセージ モード: ステアリング (デフォルト)、キュー、または自動 (ライブ ターンをステアリングし、そうでない場合はライブ ターンを開始)",
  "Model ID for the thread. Omit to use the project's remembered default for the resolved provider":
    "スレッドのモデル ID。解決されたプロバイダーに対してプロジェクトの記憶されているデフォルトを使用することを省略します。",
  "Model ID for this message": "このメッセージのモデル ID",
  "Model ID to send it with; the message text is optional":
    "送信に使用するモデル ID。メッセージテキストはオプションです",
  "Model override for the queued message":
    "キューに入れられたメッセージのモデル オーバーライド",
  "Move a file or directory": "ファイルまたはディレクトリを移動する",
  "Move a pinned thread between adjacent pinned threads":
    "ピン留めされたスレッドを隣接するピン留めされたスレッド間に移動する",
  "Move a project between adjacent projects":
    "隣接するプロジェクト間でプロジェクトを移動する",
  "Move a queued message between adjacent messages":
    "キューに入れられたメッセージを隣接するメッセージ間で移動する",
  "Move existing bb server data on the target aside before the move":
    "移動前にターゲット上の既存の bb サーバー データを脇に移動します。",
  "Move the bb server to another machine (experimental)":
    "bb サーバーを別のマシンに移動します (実験的)",
  "Move the thread into a section": "スレッドをセクションに移動します",
  "Moved to bb git branches": "bb git ブランチに移動しました",
  "Moved to bb git diff": "bb git diff に移動しました",
  "Moved to bb git file": "bb git ファイルに移動",
  "Moved to bb git files": "bb git ファイルに移動",
  "Moved to bb git patch": "bb git パッチに移動",
  "Moved to bb git status": "bb git ステータスに移動しました",
  "Moved to bb git viewed": "bb git に移動しました",
  "New credential file (mode 0600); endpoint works only on browser host":
    "新しい認証情報ファイル (モード 0600);エンドポイントはブラウザホスト上でのみ動作します",
  "New local JPEG file": "新しいローカル JPEG ファイル",
  "New local path for a local path source":
    "ローカル パス ソースの新しいローカル パス",
  "Next pinned thread, or omit for the end":
    "次の固定スレッド、または最後を省略",
  "Next project, or omit for the end": "次のプロジェクト、または最後まで省略",
  "Next queued message, or omit for the end":
    "キューに入れられた次のメッセージ、または末尾を省略",
  "Number of lines to show": "表示する行数",
  "Only close if no user input was sent":
    "ユーザー入力が送信されなかった場合にのみ閉じます",
  "Only count failures newer than this (for example 24h or 7d)":
    "これより新しい障害のみをカウントします (たとえば、24 時間または 7 日)。",
  "Only environments in this project": "このプロジェクト内の環境のみ",
  "Only environments in this status: provisioning, ready, error, destroyed":
    "このステータスの環境のみ: プロビジョニング、準備完了、エラー、破棄されました",
  'Only environments kept alive by this holder: "user" or "plugin:<plugin-id>"':
    "このホルダーによって維持される環境のみ: 「ユーザー」または「プラグイン:<plugin-id>」",
  "Only environments on this machine": "このマシン上の環境のみ",
  "Only environments produced by this environment provider":
    "この環境プロバイダーによって作成された環境のみ",
  "Only output chunks from this sequence":
    "このシーケンスからのチャンクのみを出力します",
  "Only the environment its provider named with this instance key":
    "このインスタンス キーでプロバイダーが名前を付けた環境のみ",
  "Only write when the current hash matches":
    "現在のハッシュが一致する場合にのみ書き込みます",
  "Open a BB thread, optionally with a file in its panel":
    "BB スレッドを開きます (オプションでパネルにファイルを含めることもできます)",
  "Open in right, down, left, top, or replace placement; edge placements add panes through pane 8, then replace the focused pane":
    "右、下、左、上で開くか、配置を置き換えます。エッジ配置では、ペイン 8 からペインを追加し、フォーカスされたペインを置き換えます。",
  "Optional first prompt; omit for an idle fork":
    "オプションの最初のプロンプト。アイドルフォークの場合は省略します",
  "Optional transcription context": "オプションの転写コンテキスト",
  "Output JSON": "JSONを出力する",
  "Output format: json (raw events), minimal (compact timeline), verbose (expanded timeline)":
    "出力形式: json (生のイベント)、最小限 (コンパクトなタイムライン)、冗長 (拡張されたタイムライン)",
  "Output the raw update results as JSON":
    "生の更新結果を JSON として出力します",
  "Owning thread ID": "所有スレッドID",
  "Pane action: maximize, restore, toggle, spotlight, or clear-spotlight":
    "ペインのアクション: 最大化、復元、切り替え、スポットライト、またはスポットライトのクリア",
  "Parent the new thread to BB_THREAD_ID":
    "新しいスレッドを BB_THREAD_ID の親にします",
  "Parent thread ID for worker thread links":
    "ワーカー スレッド リンクの親スレッド ID",
  "Permission mode: accept-edits, auto, or full":
    "許可モード: 編集受け入れ、自動、または完全",
  "Persist agent-only context on the fork start":
    "フォーク開始時にエージェント専用コンテキストを保持する",
  "Persisted non-secret inputs for --new-machine or a composed --environment-provider; store credentials in plugin settings":
    "--new-machine または合成された --environment-provider の永続的な非シークレット入力。認証情報をプラグイン設定に保存する",
  "Pin a thread": "スレッドを固定する",
  "Plugin that registers the service, when several plugins use the same service id":
    "複数のプラグインが同じサービス ID を使用する場合に、サービスを登録するプラグイン",
  "Point one of a project's extra folders at another path":
    "プロジェクトの追加フォルダーの 1 つを別のパスに指定します",
  "Poll for new lines every second (Ctrl+C to stop)":
    "新しい行を毎秒ポーリングします (停止するには Ctrl+C)",
  "Polling interval as a number of milliseconds or a duration with a unit (500ms, 90s, 5m, 2h) (default: starts at 100ms and backs off to 1s)":
    "ポーリング間隔 (ミリ秒単位、または単位 (500 ミリ秒、90 秒、5 分、2 時間) での期間) (デフォルト: 100 ミリ秒で開始し、1 秒に戻ります)",
  "Press Enter after the text": "テキストの後に Enter キーを押します",
  "Previous pinned thread, or omit for the start":
    "以前の固定スレッド、または開始時に省略",
  "Previous project, or omit for the start":
    "前のプロジェクト、または開始時に省略",
  "Previous queued message, or omit for the start":
    "以前にキューに入れられたメッセージ、または開始時に省略",
  "Print a plugin's log: bb.log output plus its load, handler, service and host-worker failures":
    "プラグインのログを出力します: bb.log 出力とそのロード、ハンドラー、サービス、およびホストワーカーのエラー",
  "Print an installed skill file":
    "インストールされているスキルファイルを印刷する",
  "Print changed tab snapshots every two seconds until interrupted":
    "中断されるまで、変更されたタブのスナップショットを 2 秒ごとに印刷します",
  "Print machine-readable JSON output": "機械可読な JSON 出力を印刷する",
  "Print machine-readable JSON output (alias for --format json)":
    "機械可読な JSON 出力を印刷します (--format json のエイリアス)",
  "Print machine-readable download metadata":
    "機械可読なダウンロード メタデータを印刷する",
  "Print one message: the msg value of a message link or @thread:<id>#msg=<seq> mention":
    "1 つのメッセージを出力します: メッセージ リンクの msg 値、または @thread:<id>#msg=<seq> メンション",
  "Print plain text, with colors and progress redraws removed":
    "色と進行状況の再描画を削除したプレーンテキストを印刷します。",
  "Print terminal output from daemon scrollback":
    "デーモンのスクロールバックからのターミナル出力を表示します。",
  "Print the checklist without moving": "移動せずにチェックリストを印刷する",
  "Print the directory where custom themes live":
    "カスタム テーマが存在するディレクトリを出力します。",
  'Print the plugin\'s HTTP token (for routes registered with auth: "token")':
    'プラグインの HTTP トークンを出力します (認証: "token" で登録されたルートの場合)',
  "Print the theme's CSS (custom and plugin themes only)":
    "テーマの CSS を印刷します (カスタム テーマとプラグイン テーマのみ)",
  "Print the uploaded attachment DTO":
    "アップロードされた添付ファイルを印刷する DTO",
  "Print the whole thread by paging through every entry (cannot be combined with --limit)":
    "すべてのエントリをページングしてスレッド全体を出力します (--limit と組み合わせることはできません)",
  "Project ID": "プロジェクトID",
  "Project ID (defaults to BB_PROJECT_ID or personal)":
    "プロジェクト ID (デフォルトは BB_PROJECT_ID または個人)",
  "Project environment workspace": "プロジェクト環境ワークスペース",
  "Project name": "プロジェクト名",
  "Project source machine": "プロジェクトソースマシン",
  "Project source path": "プロジェクトのソースパス",
  "Project to create it in": "作成するプロジェクト",
  "Project whose checkout on the machine the provider reads its models and options from":
    "マシン上のチェックアウトでプロバイダーがそのモデルとオプションを読み取るプロジェクト",
  "Provide a free-text answer": "自由記述で回答してください",
  "Provider ID": "プロバイダーID",
  "Provider ID for the thread. Omit to use the project's remembered provider choice":
    "スレッドのプロバイダー ID。プロジェクトで記憶されているプロバイダーの選択の使用を省略します",
  "Provider inputs as JSON": "プロバイダーは JSON として入力します",
  "Provider inputs as JSON; `bb environment providers --json` shows each schema":
    "プロバイダーは JSON として入力します。 `bb environment providers --json` は各スキーマを示します",
  "Put routes first in this order; unlisted routes keep their default rank after them":
    "この順序でルートを最初に置きます。リストされていないルートはその後もデフォルトのランクを維持します",
  "Re-read one marketplace catalog, or every one of them. Discovery metadata and icons only: a refresh never installs, updates, or runs plugin code":
    "マーケットプレイスのカタログを 1 つ、またはすべてを再読します。メタデータとアイコンのみを検出します。更新してもプラグイン コードのインストール、更新、実行は行われません。",
  "Read JSON input from a file; defaults to null":
    "ファイルから JSON 入力を読み取ります。デフォルトはnullです",
  "Read a file": "ファイルを読む",
  "Read a value from stdin; remove one trailing newline":
    "標準入力から値を読み取ります。末尾の改行を 1 つ削除する",
  "Read and manage files on BB machines":
    "BB マシン上のファイルの読み取りと管理",
  "Read bytes from stdin": "標準入力からバイトを読み取る",
  "Read file content from stdin": "標準入力からファイルの内容を読み取ります",
  "Read marketplace.json from this directory of a git: repository instead of its root":
    "ルートではなく git: リポジトリのこのディレクトリからmarketplace.jsonを読み取ります。",
  "Read project workspace file content":
    "プロジェクトワークスペースファイルの内容を読み取る",
  "Read the bootstrap bundle from a file":
    "ファイルからブートストラップ バンドルを読み取る",
  "Read the first prompt from a file instead of --prompt; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "--prompt の代わりにファイルから最初のプロンプトを読み取ります。 - を使用して標準入力を読み取ります。複数行のテキストにはこれを推奨します。二重引用符の内側では、bb がそれらを認識する前にシェルが `backticks` と $(...) を実行します。",
  "Read the initial prompt from a file instead of --prompt; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "--prompt ではなくファイルから最初のプロンプトを読み取ります。 - を使用して標準入力を読み取ります。複数行のテキストにはこれを推奨します。二重引用符の内側では、bb がそれらを認識する前にシェルが `backticks` と $(...) を実行します。",
  "Read the message from a file instead of [message]; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "[メッセージ] の代わりにファイルからメッセージを読み取ります。 - を使用して標準入力を読み取ります。複数行のテキストにはこれを推奨します。二重引用符内では、bb がそれらを認識する前にシェルが `backticks` と $(...) を実行します。",
  "Read the replacement message from a file; use - to read stdin. Prefer this for multi-line text: inside double quotes the shell runs `backticks` and $(...) before bb sees them":
    "ファイルから置換メッセージを読み取ります。 - を使用して標準入力を読み取ります。複数行のテキストにはこれを推奨します。二重引用符内では、bb がそれらを認識する前にシェルが `backticks` と $(...) を実行します。",
  "Reasoning level id the model lists: low, medium, high, xhigh, max, or a provider-specific id":
    "モデルがリストする推論レベル ID: low、medium、high、xhigh、max、またはプロバイダー固有の ID",
  "Reconcile provider compute with the machine's recorded state":
    "プロバイダーの計算とマシンの記録された状態を照合する",
  "Reconnect a machine, keeping its host ID":
    "ホスト ID を維持したままマシンを再接続します",
  "Recursively list files": "ファイルを再帰的にリストする",
  "Reload BB's managed configuration": "BB の管理対象設定をリロードします",
  "Reload one plugin, or all plugins":
    "1 つのプラグインまたはすべてのプラグインをリロードします",
  "Remove a directory recursively": "ディレクトリを再帰的に削除する",
  "Remove a file or directory": "ファイルまたはディレクトリを削除する",
  "Remove an extra folder from a project":
    "プロジェクトから余分なフォルダーを削除する",
  "Remove an installed plugin and delete its settings, secrets, stored files, and schedules (git:/npm: managed files are deleted; local path sources stay on disk). To move a local plugin to another directory, install the new path instead":
    "インストールされているプラグインを削除し、その設定、シークレット、保存されているファイル、スケジュールを削除します (git:/npm: 管理対象ファイルは削除され、ローカル パス ソースはディスク上に残ります)。ローカル プラグインを別のディレクトリに移動するには、代わりに新しいパスをインストールします",
  "Remove its send time so it goes once nothing else holds it; the message text is optional":
    "送信時間を削除して、他に保持されるものがなくなったら送信を終了します。メッセージテキストはオプションです",
  "Remove local-network (stops listening on LAN addresses) or direct (clears its URL)":
    "ローカルネットワークを削除する (LAN アドレスでのリッスンを停止する) またはダイレクト (URL をクリアする)",
  "Remove the thread from its section":
    "スレッドをそのセクションから削除します",
  "Remove this project's override and restore inheritance":
    "このプロジェクトのオーバーライドを削除し、継承を復元します",
  "Rename a terminal session": "ターミナルセッションの名前を変更する",
  "Rename a thread section": "スレッドセクションの名前を変更する",
  "Rename an execution machine": "実行マシンの名前を変更する",
  "Replace a terminal with a shell in the same scope":
    "端末を同じスコープ内のシェルに置き換えます。",
  "Replace a thread's title with one generated from its task and latest messages":
    "スレッドのタイトルを、そのタスクと最新のメッセージから生成されたタイトルに置き換えます。",
  "Replace an accepted user message and rerun from that point":
    "受け入れられたユーザーメッセージを置き換えて、その時点から再実行します",
  "Replace an editable skill's SKILL.md from a local file":
    "編集可能なスキルの SKILL.md をローカル ファイルから置き換えます",
  "Replace persisted panel tabs with revision checking":
    "永続化されたパネル タブをリビジョン チェックで置き換えます",
  "Replacement message text": "置換メッセージテキスト",
  "Report whether the SDK surface is current; write nothing":
    "SDK サーフェスが最新かどうかを報告します。何も書かない",
  "Request compaction of an idle or errored thread's context":
    "アイドル状態またはエラーが発生したスレッドのコンテキストの圧縮をリクエストします",
  "Request provider cleanup; refused while threads are live or stopping":
    "プロバイダーのクリーンアップを要求します。スレッドが生きているか停止している間は拒否されました",
  "Reset a UI preference to its default": "UI 設定をデフォルトにリセットする",
  "Reset one command override or all keyboard overrides":
    "1 つのコマンド オーバーライドまたはすべてのキーボード オーバーライドをリセットします",
  "Reset the favicon color without changing the theme":
    "テーマを変更せずにファビコンの色をリセットする",
  "Reset to the Default theme": "デフォルトのテーマにリセット",
  "Resize a terminal session": "ターミナルセッションのサイズを変更する",
  "Resolve a git: semver range over <prefix>vX.Y.Z tags (monorepo tagging)":
    "<prefix>vX.Y.Z タグ上の git: semver 範囲を解決します (モノリポジトリのタグ付け)",
  "Restore the workspace of a thread whose environment was destroyed, when its environment provider supports restoring":
    "環境プロバイダーが復元をサポートしている場合、環境が破壊されたスレッドのワークスペースを復元します。",
  "Results per page; above 48 leaves lifetime install counts unresolved":
    "ページごとの結果。 48 を超えると生涯インストール数が未解決のままになります",
  "Resume a suspended provider-managed execution machine":
    "一時停止されたプロバイダー管理の実行マシンを再開する",
  "Retry a failed provider teardown immediately":
    "失敗したプロバイダーのティアダウンをすぐに再試行します",
  "Retry a pending daemon protocol update now":
    "保留中のデーモン プロトコルの更新を今すぐ再試行してください",
  "Retry the failed turn on a thread": "失敗したスレッドのターンを再試行します",
  "Retry this turn request id specifically; fails when it is not the thread's failed turn":
    "このターンのリクエスト ID を指定して再試行してください。スレッドの失敗したターンではない場合は失敗します",
  "Return at most the last N bytes of output":
    "出力の最後の N バイトまでを返します",
  "Return events after this sequence number; json format only":
    "このシーケンス番号の後のイベントを返します。 json形式のみ",
  "Return once new output contains text, ignoring terminal escapes":
    "新しい出力にテキストが含まれると、ターミナルエスケープを無視して戻ります。",
  "Return once new output matches a regular expression, ignoring terminal escapes":
    "新しい出力が正規表現に一致すると、ターミナルエスケープを無視して戻ります。",
  "Return once the output contains this text instead of waiting for exit":
    "出力にこのテキストが含まれると、終了を待たずに戻ります。",
  "Return once the output matches this regular expression instead of waiting for exit":
    "出力がこの正規表現と一致したら、終了を待たずに戻ります",
  "Return once the update starts instead of following it":
    "更新が開始されたら、従うのではなく戻る",
  "Return the creating host ID immediately": "作成中のホストIDをすぐに返します",
  "Reuse a stable key when retrying creation":
    "作成を再試行するときに安定したキーを再使用する",
  "Reveal a native tab in its desktop window":
    "デスクトップウィンドウにネイティブタブを表示します",
  "Revision returned by bb skill show --json":
    "bb スキル ショー --json によって返されたリビジョン",
  "Revoke and remove an execution machine": "実行マシンを取り消して削除する",
  "Run a command in a new terminal and return its output and exit code":
    "新しいターミナルでコマンドを実行し、その出力と終了コードを返します。",
  "Run a plugin's CLI command (explicit form of `bb <command> ...`)":
    "プラグインの CLI コマンドを実行します (`bb <command> ...` の明示的な形式)",
  "Run a sample through the current choice for thread-title or commit-message":
    "thread-title または commit-message の現在の選択に従ってサンプルを実行します。",
  "Run every available provider CLI install/update":
    "利用可能なプロバイダー CLI のインストール/更新をすべて実行します。",
  "Run in a terminal with this ID (term_ plus 10 characters); a retry with the same ID fails instead of running twice":
    "この ID (term_ プラス 10 文字) を使用してターミナルで実行します。同じ ID での再試行は 2 回実行されずに失敗します。",
  "Run on an environment provider by id (list them with `bb environment providers`)":
    "ID ごとに環境プロバイダーで実行します (`bb environment providers` でリストします)。",
  "Run the checks (required; bb never publishes for you)":
    "チェックを実行します (必須。BB は決して公開しません)",
  "Save a native tab screenshot without focusing it":
    "ネイティブタブのスクリーンショットをフォーカスせずに保存する",
  "Save the thread and its full event history as a .jsonl.zst thread file":
    "スレッドとその完全なイベント履歴を .jsonl.zst スレッド ファイルとして保存します。",
  "Scaffold a plugin in ./bb-plugin-<name>; accepts @scope/bb-plugin-<name>":
    "./bb-plugin-<name> でプラグインをスキャフォールディングします。 @scope/bb-plugin-<name> を受け入れます",
  "Scope eligibility to this machine": "このマシンに対する適用範囲の範囲",
  "Scope to mac, windows, or linux":
    "スコープは Mac、Windows、または Linux です",
  "Search an environment's files and directories":
    "環境のファイルとディレクトリを検索する",
  "Search every plugin the store lists: the plugins bundled with the app, the reserved bb-community marketplace catalog, and any third-party marketplace added on this host. The Marketplace column names the source; BB does not review bb-community or third-party listings":
    "ストアにリストされているすべてのプラグインを検索します。アプリにバンドルされているプラグイン、予約された bb-community マーケットプレイス カタログ、およびこのホストに追加されたサードパーティ マーケットプレイスです。マーケットプレイスの列にはソースの名前が付けられます。 BB は bb-community またはサードパーティのリスティングをレビューしません",
  "Search project workspace files and directories":
    "プロジェクトのワークスペース ファイルとディレクトリを検索する",
  "Search the skills.sh registry, or list what is trending with no query":
    "skill.sh レジストリを検索するか、クエリなしでトレンドをリストします。",
  "Search threads and messages": "スレッドとメッセージを検索する",
  "Select an option value; repeat for multi-select answers":
    "オプション値を選択します。複数選択の回答を繰り返す",
  "Send a follow-up message to a thread":
    "スレッドにフォローアップ メッセージを送信する",
  "Send and remove a queued message":
    "キューに入れられたメッセージの送信と削除",
  "Send input to a terminal session": "入力をターミナルセッションに送信する",
  "Send the message as the provider's /plan action so the agent proposes a plan for approval before executing":
    "プロバイダーの /plan アクションとしてメッセージを送信し、エージェントが実行前に承認のための計画を提案するようにします。",
  "Service tier id the provider lists for the model, such as default or fast (see `bb provider models`)":
    "プロバイダーがモデルに対してリストするサービス層 ID (デフォルトまたは高速など) (`bb provider models` を参照)",
  "Set a Settings → General preference":
    "「設定」→「一般」環境設定を設定します。",
  "Set a UI preference; lists, maps and null take JSON":
    "UI 設定を設定します。リスト、マップ、null は JSON を受け取ります",
  "Set a command shortcut; use 'disabled' to clear it":
    "コマンドのショートカットを設定します。それをクリアするには「無効」を使用してください",
  "Set an experiment value": "実験値を設定する",
  "Set an override for this project": "このプロジェクトの上書きを設定します",
  "Set the environment display name": "環境表示名を設定する",
  "Set the favicon color (red, orange, yellow, green, teal, blue, purple, pink, or default)":
    "ファビコンの色を設定します (赤、オレンジ、黄、緑、青緑、青、紫、ピンク、またはデフォルト)",
  "Set the favicon color in the same appearance update":
    "同じ外観更新でファビコンの色を設定する",
  "Set the grouped queued-message prefix":
    "グループ化されたキューに入れられたメッセージのプレフィックスを設定します",
  "Set the merge-base branch override":
    "マージベースブランチのオーバーライドを設定する",
  "Set the parent thread id": "親スレッドIDを設定します",
  "Set the project name": "プロジェクト名を設定します",
  "Set the service for a task (thread-title, commit-message, voice): automatic, off, or a service id":
    "タスクのサービス (スレッド タイトル、コミット メッセージ、音声) を設定します: 自動、オフ、またはサービス ID",
  "Set the sticky model applied on the thread's next turn":
    "スレッドの次のターンに適用されるスティッキー モデルを設定します",
  "Set the sticky reasoning level applied on the thread's next turn: low, medium, high, xhigh, max (provider-dependent)":
    "スレッドの次のターンに適用されるスティッキー推論レベルを設定します: low、medium、high、xhigh、max (プロバイダー依存)",
  "Set the thread title": "スレッドのタイトルを設定する",
  "Show a plugin's settings, or change them: config <id> set <key> <value> | config <id> unset <key>":
    "プラグインの設定を表示または変更します。 config <id> set <key> <value> |設定 <id> <key> の設定を解除",
  "Show a terminal session": "ターミナルセッションを表示する",
  "Show an installed plugin's resolved source and history":
    "インストールされているプラグインの解決されたソースと履歴を表示する",
  "Show an interaction": "インタラクションを表示する",
  "Show background plugin updates and results retained for ten minutes; running jobs survive client disconnections, but not a server restart":
    "バックグラウンドでのプラグインの更新と結果を 10 分間表示します。実行中のジョブはクライアントの切断後も存続しますが、サーバーの再起動後は存続しません",
  "Show bb and provider CLI update status across machines":
    "マシン全体で bb およびプロバイダー CLI の更新ステータスを表示する",
  "Show current context": "現在のコンテキストを表示",
  "Show each task's selection and every registered AI service":
    "各タスクの選択内容と登録されているすべての AI サービスを表示します",
  "Show environment details": "環境の詳細を表示する",
  "Show execution machine details": "実行マシンの詳細を表示する",
  "Show iOS TestFlight and Android APK download links":
    "iOS TestFlight と Android APK のダウンロード リンクを表示する",
  "Show one UI preference": "1 つの UI 設定を表示する",
  "Show only archived threads": "アーカイブされたスレッドのみを表示",
  "Show only this thread ID, leaving out unknown or deleted IDs (repeatable, up to 200)":
    "不明な ID または削除された ID を除外して、このスレッド ID のみを表示します (繰り返し可能、最大 200)",
  "Show only threads outside sections": "セクション外のスレッドのみを表示",
  "Show or hide held-modifier shortcut hints":
    "保持されているモディファイアのショートカット ヒントを表示または非表示にする",
  "Show or set whether each provider's finished turns collapse or stay flat (collapse, flat, or default)":
    "各プロバイダーの終了ターンが崩壊するかフラットのままかを表示または設定します (崩壊、フラット、またはデフォルト)。",
  "Show persisted panel tabs": "永続化されたパネルタブを表示する",
  "Show plugin safe mode, or turn it on or off. `on` stops every plugin you installed (official store plugins included) while plugins included with bb keep running; `off` restarts the ones that were enabled and exits 1 if any fail to start":
    "プラグインのセーフ モードを表示するか、オンまたはオフにします。 `on` は、インストールしたすべてのプラグイン (公式ストア プラグインを含む) を停止しますが、bb に含まれるプラグインは実行し続けます。 `off` は有効になっていたものを再起動し、起動に失敗したものがある場合は 1 を終了します。",
  "Show project details": "プロジェクトの詳細を表示",
  "Show provider usage limits": "プロバイダーの使用制限を表示する",
  "Show registered provider CLI installation/update status":
    "登録されたプロバイダー CLI のインストール/更新ステータスを表示する",
  "Show registry metadata and the bounded file preview":
    "レジストリのメタデータと制限されたファイルのプレビューを表示する",
  "Show server-backed settings and feature state":
    "サーバーベースの設定と機能の状態を表示する",
  "Show the BB system overview and CLI guide; `bb guide commands [group]` lists every core command on one page":
    "BB システムの概要と CLI ガイドを表示します。 `bb guide commands [group]` は、すべてのコア コマンドを 1 ページにリストします。",
  "Show the active theme, or resolve a theme by id without activating it":
    "アクティブなテーマを表示するか、アクティブ化せずに ID によってテーマを解決します",
  "Show the first-run setup guide again":
    "初回実行セットアップガイドを再度表示する",
  "Show the latest recorded context window usage and available breakdown":
    "最新の記録されたコンテキスト ウィンドウの使用状況と利用可能な内訳を表示します。",
  "Show the new native tab": "新しいネイティブ タブを表示する",
  "Show the server move in progress or the last completed move":
    "進行中のサーバー移動または最後に完了した移動を表示します",
  "Show this project's overrides and inherited global variables":
    "このプロジェクトのオーバーライドと継承されたグローバル変数を表示します",
  "Show thread details and pull request status":
    "スレッドの詳細とプル リクエストのステータスを表示する",
  "Show thread event log": "スレッドイベントログを表示",
  "Show whether bb can update itself and what is available":
    "bb 自体を更新できるかどうか、および利用可能なものを表示する",
  "Show whether bb updates itself automatically, or turn it on or off. `on` checks every hour and restarts bb into a new version once no thread has run for 15 minutes; `off` stops checking and drops a waiting update":
    "bb が自動的に更新されるかどうか、またはオンまたはオフにするかを表示します。 `on` は 1 時間ごとにチェックし、15 分間スレッドが実行されないと bb を新しいバージョンに再起動します。 `off` はチェックを停止し、待機中のアップデートをドロップします",
  "Show whether each machine has bb's built-in CLI skills installed":
    "各マシンに bb の組み込み CLI スキルがインストールされているかどうかを表示します",
  "Show whether the bb CLI is installed for use outside bb":
    "bb CLI が bb の外部で使用するためにインストールされているかどうかを表示します",
  "Skill-relative file path": "スキル相対ファイルパス",
  "Skip a waiting update until a newer version appears":
    "新しいバージョンが登場するまで待機中のアップデートをスキップする",
  "Skip confirmation prompt": "確認プロンプトをスキップする",
  "Skip confirmation prompts": "確認プロンプトをスキップする",
  "Skip dot-prefixed files and directories":
    "ドット接頭辞の付いたファイルとディレクトリをスキップする",
  "Skip the confirmation before abandoning a move that needs recovery":
    "回復が必要な移動を放棄する前に確認をスキップする",
  "Skip the confirmation prompt": "確認プロンプトをスキップする",
  "Skip the live catalog, reserved ids, GitHub, and npm registry lookups":
    "ライブ カタログ、予約済み ID、GitHub、および npm レジストリ ルックアップをスキップします。",
  "Skip this many rows": "この数の行をスキップします",
  "Skip this many threads": "この数のスレッドをスキップします",
  "Source browser ID from `bb browser import-sources`":
    "`bb browser import-sources` からのソース ブラウザ ID",
  "Source machine ID": "ソースマシンID",
  "Source profile directory as printed by `bb browser import-sources`":
    "`bb browser import-sources` によって出力されるソース プロファイル ディレクトリ",
  "Source thread for a fork": "フォークのソーススレッド",
  "Spawn a new thread; omitted execution flags use remembered project defaults, then the target provider catalog default":
    "新しいスレッドを生成します。省略された実行フラグは、記憶されているプロジェクトのデフォルトを使用し、次にターゲットプロバイダカタログのデフォルトを使用します。",
  "Start background updates and return their job IDs":
    "バックグラウンド更新を開始し、ジョブ ID を返します",
  "Start from sequence 0": "シーケンス 0 から開始",
  "Start from this output sequence (default: the current end for --contains or --regex, 0 otherwise)":
    "この出力シーケンスから開始します (デフォルト: --contains または --regex の場合は現在の終了、それ以外の場合は 0)",
  "Start the install in the background and print its job; follow it with `bb plugin install-jobs`":
    "バックグラウンドでインストールを開始し、そのジョブを印刷します。 `bb plugin install-jobs`でフォローしてください",
  "Stop automation and keep tabs open":
    "自動化を停止し、タブを開いたままにします",
  "Stop one background task without stopping the thread or its other tasks":
    "スレッドや他のタスクを停止せずに、1 つのバックグラウンド タスクを停止します。",
  "Stop waiting after a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h); the command keeps running":
    "秒数またはユニットの持続時間 (500 ミリ秒、90 秒、5 分、2 時間) が経過したら待機を停止します。コマンドは実行を続けます",
  "Stop waiting after a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h); the terminal keeps running":
    "秒数またはユニットの持続時間 (500 ミリ秒、90 秒、5 分、2 時間) が経過したら待機を停止します。端末は実行し続けます",
  "Stop work and release the loaded agent runtime":
    "作業を停止し、ロードされたエージェント ランタイムを解放します。",
  "Suspend a provider-managed execution machine":
    "プロバイダー管理の実行マシンを一時停止する",
  "Switch a plugin that vendors types/ to the @get-bb/plugin-sdk npm package (default: cwd): pin the SDK where `bb plugin types` would, drop the tsconfig path map, delete the vendored declarations, and rewrite pre-rename @bb/plugin-sdk imports in the plugin's sources; prints the plan and asks first":
    "ベンダーが type/ するプラグインを @get-bb/plugin-sdk npm パッケージ (デフォルト: cwd) に切り替えます。`bb plugin types` が使用する SDK を固定し、tsconfig パス マップを削除し、ベンダー宣言を削除して、プラグインのソース内の名前変更前の @bb/plugin-sdk インポートを書き換えます。計画を印刷して最初に質問します",
  "Switch to a built-in, custom, or plugin-contributed theme by id":
    "ID によって組み込みテーマ、カスタムテーマ、またはプラグイン提供のテーマに切り替える",
  "Sync a package-layout plugin's @get-bb/plugin-sdk surface to the running bb (default: cwd): repin the npm package (in dependencies when an entry imports an SDK subpath the build bundles from the plugin's own install, such as @get-bb/plugin-sdk/provider-bridge, since Git installs omit devDependencies; otherwise in devDependencies) and the declared type-only devDependencies of the packages bb shims at runtime (sonner, vaul, the portal radix families, ...); legacy vendored-layout plugins must migrate first":
    "パッケージ レイアウト プラグインの @get-bb/plugin-sdk サーフェスを実行中の bb (デフォルト: cwd) に同期します。 npm パッケージ (エントリが SDK サブパスをインポートするときの依存関係では、Git インストールでは devDependency が省略されるため、@get-bb/plugin-sdk/provider-bridge などのプラグイン自体のインストールからビルドがバンドルされます) と宣言されたパッケージを再ピンします。実行時のパッケージ bb shims のタイプのみの devDependency (sonner、vaul、ポータル基数ファミリーなど)。従来のベンダー レイアウト プラグインを最初に移行する必要があります",
  "Take the bb CLI that bb installed off PATH":
    "bb がインストールした bb CLI を PATH から外します",
  "Tally failed bb invocations recorded on this machine, most frequent first (records the command path, error code, and the unknown command or flag; never argument values)":
    "このマシンに記録された失敗した bb 呼び出しを、最も頻度の高いものから順に集計します (コマンド パス、エラー コード、および不明なコマンドまたはフラグを記録します。引数の値は記録しません)",
  "Target the current thread (from BB_THREAD_ID)":
    "現在のスレッドをターゲットにします (BB_THREAD_ID から)",
  "Terminal columns": "端子列",
  "Terminal rows": "端子列",
  "Terminal title": "端末タイトル",
  "Terminal title (default: the command)":
    "ターミナルのタイトル (デフォルト: コマンド)",
  "Text to send": "送信するテキスト",
  "The form's answer as JSON, in the shape the plugin's form defines":
    "プラグインのフォームが定義する形式の JSON としてのフォームの回答",
  "Thread ID. Inside a BB thread, omit it to target the current thread; a lone argument that is not a thread ID opens that file in the current thread":
    "スレッドID。 BB スレッド内では、現在のスレッドをターゲットにする場合は省略します。スレッド ID ではない唯一の引数は、現在のスレッドでそのファイルを開きます",
  "Thread ID. Omit inside a BB thread.":
    "スレッドID。 BBスレッド内は省略します。",
  "Thread origin: fork": "スレッドの起点: フォーク",
  "Thread title": "スレッドタイトル",
  'Thread title; idle forks default to the numbered source title, e.g. "(1) foo"':
    "スレッドのタイトル;アイドル状態のフォークは、デフォルトで番号付きのソース タイトルになります。 「(1)ふー」",
  "Thread visibility: visible or hidden": "スレッドの可視性: 表示または非表示",
  "Thread visibility: visible or hidden (a child inherits its parent)":
    "スレッドの可視性: 表示または非表示 (子は親を継承します)",
  "Thread-relative or absolute file path to open":
    "開くためのスレッドの相対または絶対ファイル パス",
  "Thread-scoped terminal": "スレッドスコープ端末",
  "Timeout as a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h) (default: 1200s)":
    "タイムアウトを秒数または単位で指定する期間 (500 ミリ秒、90 秒、5 分、2 時間) (デフォルト: 1200 秒)",
  "Transcribe an audio file with BB's configured voice service":
    "BB の設定された音声サービスを使用して音声ファイルを文字に起こす",
  "Turn a disabled marketplace back on: its plugins return to search and installs, and bb refreshes its catalog":
    "無効になったマーケットプレイスを再度有効にします。プラグインが検索とインストールに戻り、bb がカタログを更新します。",
  "Turn a marketplace off without forgetting it: bb stops refreshing its catalog and hides its plugins from search and installs. Installed plugins keep running. bb-official cannot be disabled":
    "マーケットプレイスを忘れずにオフにします。bb はカタログの更新を停止し、プラグインを検索とインストールから非表示にします。インストールされたプラグインは引き続き実行されます。 bb-official を無効にすることはできません",
  "Unarchive a thread": "スレッドのアーカイブを解除する",
  "Unlock even when the new server still answers at its address":
    "新しいサーバーがまだそのアドレスで応答している場合でもロックを解除します",
  "Unpin a thread": "スレッドの固定を解除する",
  "Update a project": "プロジェクトを更新する",
  "Update a project source": "プロジェクトソースを更新する",
  "Update a queued message's text, send time, or execution options in place":
    "キューに入れられたメッセージのテキスト、送信時間、または実行オプションを適切に更新します",
  "Update a thread": "スレッドを更新する",
  "Update environment metadata": "環境メタデータを更新する",
  "Update every plugin with a compatible update":
    "互換性のあるアップデートですべてのプラグインを更新します",
  "Update once no thread is running instead of interrupting running threads":
    "実行中のスレッドを中断するのではなく、実行中のスレッドがなくなったら更新します",
  "Update one plugin, or all plugins with --all; waits for the server job by default":
    "1 つのプラグイン、またはすべてのプラグインを --all で更新します。デフォルトでサーバージョブを待ちます",
  "Update without asking about running threads":
    "実行中のスレッドについて尋ねずに更新する",
  "Upload a file read from this CLI machine":
    "この CLI マシンから読み取ったファイルをアップロードします",
  "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)":
    "絶対パスまたはファイルをアップロードします: この CLI マシンからの URL、またはアップロードされた添付ファイルのパスを渡します (反復可能)",
  "Upload and download server-managed project attachments":
    "サーバー管理のプロジェクト添付ファイルのアップロードとダウンロード",
  "Use the current thread": "現在のスレッドを使用する",
  "Visible controller name": "表示されるコントローラ名",
  "Voice input utilities": "音声入力ユーティリティ",
  "Wait for a terminal to exit or print text, then return its output and exit code":
    "端末が終了するかテキストを出力するのを待ってから、その出力と終了コードを返します。",
  "Wait for a thread status or event (defaults to --status idle)":
    "スレッドのステータスまたはイベントを待機します (デフォルトは --status アイドル)",
  "Wait until the terminal exits (the default)":
    "ターミナルが終了するまで待ちます (デフォルト)",
  "Wait until the thread log includes this event type":
    "スレッド ログにこのイベント タイプが含まれるまで待ちます",
  "Wait until the thread reaches this status":
    "スレッドがこのステータスに達するまで待ちます",
  "Watch a plugin's sources: rebuild its frontend (unminified, for readable stack traces), host, and provider-bridge bundles when declared, then reload it on every change (Ctrl+C to stop)":
    "プラグインのソースを監視します。宣言されたときにフロントエンド (縮小されていない、スタック トレースが読み取れるように)、ホスト、およびプロバイダー ブリッジ バンドルを再構築し、変更のたびに再ロードします (停止するには Ctrl+C)。",
  "Where to write the file (default: ./<thread id>.jsonl.zst)":
    "ファイルを書き込む場所 (デフォルト: ./<thread id>.jsonl.zst)",
  "Which turn outcomes wake the parent thread: auto (every outcome), stuck (failed, interrupted, or blocked on an approval or question), or off":
    "どのターン結果が親スレッドを起動するか: 自動 (すべての結果)、スタック (承認または質問で失敗、中断、またはブロック)、またはオフ",
  "Why it is being retried, shown on the queued row":
    "再試行の理由はキューに入れられた行に表示されます",
  "With --message, also print up to this many messages before and after it (0-20)":
    "--message を使用すると、その前後にこの数までのメッセージも出力します (0 ～ 20)",
  "Working directory for --machine or --host":
    "--machine または --host の作業ディレクトリ",
  "Write a UTF-8 file": "UTF-8ファイルを書き込む",
  "Write private CDP connection JSON to a new local file":
    "プライベート CDP 接続 JSON を新しいローカル ファイルに書き込みます",
  "Write the archive to this file": "アーカイブをこのファイルに書き込みます",
  "Zero-based result page": "ゼロベースの結果ページ",
};
