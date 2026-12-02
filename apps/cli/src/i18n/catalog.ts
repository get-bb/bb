export const enMessages = {
  "cli.description": "BB CLI - manage your AI coding agents",
  "cli.langOption": "Output language (en or ja)",
  "help.currentContext": "Current context:",
  "help.projectId": "BB_PROJECT_ID:",
  "help.threadId": "BB_THREAD_ID:",
  "help.serverUrl": "BB_SERVER_URL:",
  "help.quickStart": "Quick start:",
  "help.unset": "<unset>",
  "hint.didYouMeanCommand": "Did you mean: {suggestion}?",
  "hint.didYouMeanOption": "Did you mean {suggestion}?",
  "hint.commands": "Commands: {commands}",
  "hint.options": "Options: {options}",
  "hint.usage": "Usage: {usage}",
  "hint.pluginCommand":
    "Plugins add commands only while they are installed and enabled. If '{name}' is a plugin command, check `bb plugin list`.",
  "hint.passPrompt":
    "Pass --prompt <text>, or --prompt-file <path> (use - to read stdin).",
  "hint.listBrowserInstances":
    "List desktop browser instances with `bb browser instances --host <id> --json`.",
  "hint.listProjectIds": "List project IDs with `bb project list`.",
  "hint.thisThreadProject": "This thread's project is {id}.",
  "hint.addProject": "This thread's project is {id}; add --project {id}.",
  "hint.listThreadIds": "List thread IDs with `bb thread list`.",
  "hint.currentThread": "The current thread is {id}.",
  "hint.addThread": "The current thread is {id}; add --thread {id}.",
  "hint.listTerminalIds":
    "List terminal IDs with `bb terminal list --thread <id>`.",
  "hint.listThisThreadTerminalIds":
    "List this thread's terminal IDs with `bb terminal list --thread {id}`.",
  "hint.listEnvironmentIds": "List environment IDs with `bb environment list`.",
  "hint.currentEnvironment": "The current environment is {id}.",
  "hint.addEnvironment":
    "The current environment is {id}; add --environment {id}.",
  "hint.listMachineIds": "List machine IDs with `bb machine list`.",
  "hint.threadRunsOn": "This thread runs on {id}; add {flag} {id}.",
  "hint.passThreadId":
    "Pass a thread ID; --self is unavailable because BB_THREAD_ID is not set.",
  "hint.useSelf":
    "Add --self to target the current thread ({id}), or pass a thread ID.",
  "hint.terminalScope":
    "Add one of --thread <id>, --environment <id>, or --machine <id-or-name>.",
  "hint.terminalScopeForThread":
    "For this thread's terminals add --thread {id}.",
  "error.unknownCommand": "error: unknown command '{name}'",
  "error.pluginDisabled":
    'bb {command} is provided by the "{plugin}" plugin, which is disabled — run `bb plugin enable {plugin}` or enable it in Plugins.',
  "error.connectionBlocked":
    "Cannot reach bb at {url}: {code} — the connection was blocked. bb may still be running; check sandbox or firewall rules for this shell.",
  "error.serverNotRunning":
    "bb is not running at {url} — open the bb app, then re-run this command.",
  "error.serverNoResponse":
    "bb did not respond at {url}{tried} — it may be busy or temporarily unreachable. No server response was received and your command did not run; re-run it.",
  "error.triedAttempts":
    " after {attempts} attempts (last window {timeoutMs}ms)",
  "error.triedWithin": " within {timeoutMs}ms",
  "error.serverUnreachable": "Cannot reach bb at {url}: {error}",
  "status.project": "Project: {name} ({id})",
  "status.projectId": "Project: {id}",
  "status.projectNotSet": "Project: (not set)",
  "status.thread": "Thread: {id}",
  "status.threadNotSet": "Thread: (not set)",
  "status.status": "  Status: {status}",
  "status.title": "  Title: {title}",
  "status.pinned": "  Pinned: {time}",
  "status.parent": "  Parent: {id}",
  "status.parentNotifications": "  Parent notifications: {value}",
  "status.childThreads": "Child threads: {count}",
  "status.dataDir": "Data dir: {path}",
  "status.reachableAt": "Reachable at:",
  "status.pluginsNotRunning":
    "{count} plugins not running ({list}). Run bb plugin list.",
  "status.pluginNotRunning":
    "1 plugin not running ({list}). Run bb plugin list.",
  "status.tip": "Tip: run bb guide for help getting started.",
  "status.serverUnreachable": "The bb server at {url} did not answer: {error}",
  "status.contextNotFound": "The context {context} was not found on the server",
  "status.checkContext": "Check BB_PROJECT_ID and BB_THREAD_ID.",
  "json.shape": "JSON (--json): {shape}",
  "json.errors":
    'Errors with --json: {"ok": false, "error": {code, message, hint?}} on stdout. Run `bb guide json` for every shape.',
  "guide.commandsHint":
    "Run `bb guide commands <group>` (for example `bb guide commands thread`) to include every option. Commands contributed by plugins are listed by `bb plugin list`.",
  "guide.unknownGroup": "Unknown command group '{group}'.",
} as const;

export type MessageKey = keyof typeof enMessages;

export const jaMessages: Record<MessageKey, string> = {
  "cli.description": "BB CLI - AI コーディングエージェントを管理",
  "cli.langOption": "出力言語 (en または ja)",
  "help.currentContext": "現在のコンテキスト:",
  "help.projectId": "BB_PROJECT_ID:",
  "help.threadId": "BB_THREAD_ID:",
  "help.serverUrl": "BB_SERVER_URL:",
  "help.quickStart": "クイックスタート:",
  "help.unset": "<未設定>",
  "hint.didYouMeanCommand": "もしかして: {suggestion}?",
  "hint.didYouMeanOption": "もしかして {suggestion}?",
  "hint.commands": "コマンド: {commands}",
  "hint.options": "オプション: {options}",
  "hint.usage": "使用方法: {usage}",
  "hint.pluginCommand":
    "プラグインのコマンドは、インストールされて有効な間だけ追加されます。'{name}' がプラグインのコマンドの場合は `bb plugin list` を確認してください。",
  "hint.passPrompt":
    "--prompt <text> または --prompt-file <path> を指定してください（標準入力から読む場合は -）。",
  "hint.listBrowserInstances":
    "`bb browser instances --host <id> --json` でデスクトップブラウザのインスタンスを一覧表示できます。",
  "hint.listProjectIds":
    "`bb project list` でプロジェクト ID を一覧表示できます。",
  "hint.thisThreadProject": "このスレッドのプロジェクトは {id} です。",
  "hint.addProject":
    "このスレッドのプロジェクトは {id} です。--project {id} を追加してください。",
  "hint.listThreadIds": "`bb thread list` でスレッド ID を一覧表示できます。",
  "hint.currentThread": "現在のスレッドは {id} です。",
  "hint.addThread":
    "現在のスレッドは {id} です。--thread {id} を追加してください。",
  "hint.listTerminalIds":
    "`bb terminal list --thread <id>` でターミナル ID を一覧表示できます。",
  "hint.listThisThreadTerminalIds":
    "`bb terminal list --thread {id}` でこのスレッドのターミナル ID を一覧表示できます。",
  "hint.listEnvironmentIds":
    "`bb environment list` で環境 ID を一覧表示できます。",
  "hint.currentEnvironment": "現在の環境は {id} です。",
  "hint.addEnvironment":
    "現在の環境は {id} です。--environment {id} を追加してください。",
  "hint.listMachineIds": "`bb machine list` でマシン ID を一覧表示できます。",
  "hint.threadRunsOn":
    "このスレッドは {id} で実行されています。{flag} {id} を追加してください。",
  "hint.passThreadId":
    "スレッド ID を指定してください。BB_THREAD_ID が設定されていないため --self は使用できません。",
  "hint.useSelf":
    "現在のスレッド ({id}) を対象にするには --self を追加するか、スレッド ID を指定してください。",
  "hint.terminalScope":
    "--thread <id>、--environment <id>、--machine <id-or-name> のいずれかを追加してください。",
  "hint.terminalScopeForThread":
    "このスレッドのターミナルには --thread {id} を追加してください。",
  "error.unknownCommand": "エラー: 不明なコマンド '{name}'",
  "error.pluginDisabled":
    'bb {command} はプラグイン "{plugin}" が提供していますが、現在無効です。`bb plugin enable {plugin}` を実行するか、プラグイン画面で有効にしてください。',
  "error.connectionBlocked":
    "{url} の bb に接続できません: {code} — 接続がブロックされました。bb は実行中の可能性があります。このシェルのサンドボックスまたはファイアウォール設定を確認してください。",
  "error.serverNotRunning":
    "{url} で bb が実行されていません。bb アプリを開いてから、このコマンドを再実行してください。",
  "error.serverNoResponse":
    "{url} の bb から{tried}応答がありませんでした。ビジー状態か一時的に到達不能の可能性があります。サーバーから応答がなく、コマンドは実行されていません。再実行してください。",
  "error.triedAttempts":
    "（{attempts} 回試行後、最後の待機時間 {timeoutMs}ms）",
  "error.triedWithin": "（{timeoutMs}ms 以内）",
  "error.serverUnreachable": "{url} の bb に接続できません: {error}",
  "status.project": "プロジェクト: {name} ({id})",
  "status.projectId": "プロジェクト: {id}",
  "status.projectNotSet": "プロジェクト: (未設定)",
  "status.thread": "スレッド: {id}",
  "status.threadNotSet": "スレッド: (未設定)",
  "status.status": "  状態: {status}",
  "status.title": "  タイトル: {title}",
  "status.pinned": "  ピン留め: {time}",
  "status.parent": "  親スレッド: {id}",
  "status.parentNotifications": "  親への通知: {value}",
  "status.childThreads": "子スレッド: {count}",
  "status.dataDir": "データディレクトリ: {path}",
  "status.reachableAt": "接続可能なアドレス:",
  "status.pluginsNotRunning":
    "{count} 個のプラグインが動作していません ({list})。bb plugin list を実行してください。",
  "status.pluginNotRunning":
    "1 個のプラグインが動作していません ({list})。bb plugin list を実行してください。",
  "status.tip": "ヒント: はじめに `bb guide` を実行してください。",
  "status.serverUnreachable":
    "{url} の bb サーバーから応答がありません: {error}",
  "status.contextNotFound":
    "コンテキスト {context} がサーバー上で見つかりませんでした",
  "status.checkContext": "BB_PROJECT_ID と BB_THREAD_ID を確認してください。",
  "json.shape": "JSON (--json): {shape}",
  "json.errors":
    '`--json` 指定時のエラー: {"ok": false, "error": {code, message, hint?}} を標準出力に出力します。すべての形式は `bb guide json` を参照してください。',
  "guide.commandsHint":
    "すべてのオプションを表示するには `bb guide commands <group>` (例: `bb guide commands thread`) を実行してください。プラグインが提供するコマンドは `bb plugin list` に一覧表示されます。",
  "guide.unknownGroup": "不明なコマンドグループ '{group}' です。",
};

export const jaCommandDescriptions: Readonly<Record<string, string>> = {
  "Experimental built-in desktop browser control":
    "実験的なデスクトップ内蔵ブラウザ制御",
  "Show current context": "現在のコンテキストを表示",
  "Inspect and update BB settings": "BB 設定の確認と更新",
  "Inspect and manage projects": "プロジェクトの確認と管理",
  "Manage project sources": "プロジェクトソースの管理",
  "List prompt history across threads and projects":
    "スレッドとプロジェクトをまたぐプロンプト履歴を一覧表示",
  "Manage providers and inspect their models":
    "プロバイダーの管理とモデルの確認",
  "List available providers": "利用可能なプロバイダーを一覧表示",
  "List available models for a provider":
    "プロバイダーで利用可能なモデルを一覧表示",
  "Inspect execution machines": "実行マシンの確認",
  "List execution machines": "実行マシンを一覧表示",
  "Show execution machine details": "実行マシンの詳細を表示",
  "Rename an execution machine": "実行マシンの名前を変更",
  "List installed machine providers":
    "インストール済みのマシンプロバイダーを一覧表示",
  "Create a machine using an installed provider":
    "インストール済みプロバイダーを使ってマシンを作成",
  "Enroll this machine using a private bootstrap bundle":
    "プライベートなブートストラップバンドルでこのマシンを登録",
  "Compatibility notice for removed machine join codes":
    "廃止されたマシン参加コードに関する互換性の案内",
  "Manage how devices reach the bb server, and move, export, or import it":
    "デバイスから bb サーバーへの接続方法の管理と、サーバーの移動・エクスポート・インポート",
  "Export the bb server's data to an archive":
    "bb サーバーのデータをアーカイブにエクスポート",
  "Inspect and apply bb and provider CLI updates":
    "bb とプロバイダー CLI の更新を確認して適用",
  "Check the running and latest BB versions":
    "実行中の BB バージョンと最新バージョンを確認",
  "Inspect and apply in-app updates to bb itself":
    "bb 自体のアプリ内アップデートを確認して適用",
  "Download the available bb update and restart bb into it":
    "利用可能な bb アップデートをダウンロードして再起動",
  "Inspect and install provider CLIs on a machine":
    "マシン上のプロバイダー CLI を確認・インストール",
  "Install or update a registered provider CLI by provider ID":
    "プロバイダー ID を指定して登録済みプロバイダー CLI をインストールまたは更新",
  "Show registered provider CLI installation/update status":
    "登録済みプロバイダー CLI のインストール・更新状態を表示",
  "Manage terminal sessions across threads, environments, and machines":
    "スレッド・環境・マシンにまたがるターミナルセッションの管理",
  "List terminal sessions in exactly one scope":
    "単一スコープ内のターミナルセッションを一覧表示",
  "Create a terminal session in exactly one scope":
    "単一スコープ内にターミナルセッションを作成",
  "Show a terminal session": "ターミナルセッションを表示",
  "Attach to a running terminal session": "実行中のターミナルセッションに接続",
  "Send input to a terminal session": "ターミナルセッションに入力を送信",
  "Print terminal output from daemon scrollback":
    "デーモンのスクロールバックからターミナル出力を表示",
  "Rename a terminal session": "ターミナルセッションの名前を変更",
  "Close a terminal session": "ターミナルセッションを閉じる",
  "Manage threads": "スレッドの管理",
  "List threads": "スレッドを一覧表示",
  "Show thread details and pull request status":
    "スレッドの詳細とプルリクエストの状態を表示",
  "Show thread event log": "スレッドのイベントログを表示",
  "Get the final output of a thread": "スレッドの最終出力を取得",
  "Fork a thread at its tip or a source event sequence":
    "スレッドの先端または指定イベント位置でフォーク",
  "Archive a thread": "スレッドをアーカイブ",
  "Delete a thread permanently": "スレッドを完全に削除",
  "Send a follow-up message to a thread":
    "スレッドにフォローアップメッセージを送信",
  "Stop work and release the loaded agent runtime":
    "作業を停止して読み込み済みのエージェントランタイムを解放",
  "Update a thread": "スレッドを更新",
  "Search threads and messages": "スレッドとメッセージを検索",
  "List a thread's prompt history": "スレッドのプロンプト履歴を一覧表示",
  "List queued messages; omit the thread to list every one":
    "キュー済みメッセージを一覧表示（スレッドを省略するとすべて表示）",
  "Create a queued message with text and attachments":
    "テキストと添付ファイル付きのキュー済みメッセージを作成",
  "Send and remove a queued message": "キュー済みメッセージを送信して削除",
  "Set the grouped queued-message prefix":
    "グループ化されたキュー済みメッセージのプレフィックスを設定",
  "Delete a queued message": "キュー済みメッセージを削除",
  "List thread sections": "スレッドセクションを一覧表示",
  "Create a thread section": "スレッドセクションを作成",
  "Rename a thread section": "スレッドセクションの名前を変更",
  "Delete a thread section and remove its thread assignments":
    "スレッドセクションを削除してスレッドの割り当てを解除",
  "Inspect and resolve thread interactions":
    "スレッドのインタラクションを確認して解決",
  "List interactions for a thread": "スレッドのインタラクションを一覧表示",
  "Show an interaction": "インタラクションを表示",
  "Grant a permission interaction": "権限インタラクションを承認",
  "Answer a user-question interaction":
    "ユーザーへの質問インタラクションに回答",
  "Control an open thread pane in connected BB apps":
    "接続中の BB アプリで開いているスレッドペインを操作",
  "Import a thread file to bring back a deleted thread":
    "スレッドファイルをインポートして削除済みスレッドを復元",
  "List a thread's running background tasks":
    "スレッドで実行中のバックグラウンドタスクを一覧表示",
  "List the slash commands the thread's agent has advertised":
    "スレッドのエージェントが公開しているスラッシュコマンドを一覧表示",
  "Inspect and update persisted thread panel tabs":
    "永続化されたスレッドパネルタブを確認して更新",
  "Show persisted panel tabs": "永続化されたパネルタブを表示",
  "Inspect and operate on first-class environments":
    "ファーストクラス環境の確認と操作",
  "Clean up an unused provider-managed environment":
    "未使用のプロバイダー管理環境をクリーンアップ",
  "List environments, including destroyed ones when requested":
    "環境を一覧表示（指定時は破棄済みの環境も含む）",
  "Read and manage files on BB machines":
    "BB マシン上のファイルの読み取りと管理",
  "List matching files and directories":
    "一致するファイルとディレクトリを一覧表示",
  "Create a directory": "ディレクトリを作成",
  "Remove a file or directory": "ファイルまたはディレクトリを削除",
  "Manage the app theme and favicon color":
    "アプリのテーマと favicon の色を管理",
  "Manage BB plugins": "BB プラグインの管理",
  "List installed plugins and their status":
    "インストール済みプラグインとその状態を一覧表示",
  "Check installed plugins for compatible updates":
    "インストール済みプラグインの互換アップデートを確認",
  "Manage the plugin marketplaces bb reads catalogs from":
    "bb がカタログを読み込むプラグインマーケットプレイスを管理",
  "List the marketplaces bb reads catalogs from":
    "bb がカタログを読み込むマーケットプレイスを一覧表示",
  "List, inspect, edit, install, and remove skills":
    "スキルの一覧表示・確認・編集・インストール・削除",
  "List installed and discovered skills":
    "インストール済みおよび検出されたスキルを一覧表示",
  "Print an installed skill file": "インストール済みスキルファイルを表示",
  "List files included in an installed skill":
    "インストール済みスキルに含まれるファイルを一覧表示",
  "Delete an editable user-owned skill": "編集可能なユーザー所有スキルを削除",
  "Inspect skills.sh registry entries": "skills.sh レジストリのエントリを確認",
  "Show registry metadata and the bounded file preview":
    "レジストリのメタデータと範囲付きファイルプレビューを表示",
  "Install a canonical skills.sh entry into bb user skills":
    "skills.sh の正規エントリを bb ユーザースキルにインストール",
  "Inspect local bb CLI diagnostics": "ローカル bb CLI の診断情報を確認",
  "Show the BB system overview and CLI guide; `bb guide commands [group]` lists every core command on one page":
    "BB のシステム概要と CLI ガイドを表示。`bb guide commands [group]` で主要コマンドを 1 ページに一覧表示",
  "Voice input utilities": "音声入力ユーティリティ",
  "Transcribe an audio file with BB's configured voice service":
    "BB に設定された音声サービスで音声ファイルを文字起こし",
  "List connected desktop windows on a host":
    "ホスト上の接続済みデスクトップウィンドウを一覧表示",
  "List a thread's native browser tabs":
    "スレッドのネイティブブラウザタブを一覧表示",
  "Create a tab in the BB browser profile":
    "BB ブラウザプロファイルにタブを作成",
  "Acquire exclusive, expiring control of selected tabs":
    "選択したタブの排他的・期限付き制御を取得",
  "Stop automation and keep tabs open":
    "自動化を停止してタブを開いたままにする",
  "List projects": "プロジェクトを一覧表示",
  "Find git repositories used recently on a machine":
    "マシン上で最近使用された git リポジトリを検索",
  "List a project's prompt history": "プロジェクトのプロンプト履歴を一覧表示",
  "List branches available for a project source":
    "プロジェクトソースで利用可能なブランチを一覧表示",
  "Search project workspace files and directories":
    "プロジェクトワークスペースのファイルとディレクトリを検索",
  "List provider commands and skills available to a project":
    "プロジェクトで利用可能なプロバイダーコマンドとスキルを一覧表示",
  "List files in a project workspace":
    "プロジェクトワークスペース内のファイルを一覧表示",
  "Download an attachment to this CLI machine":
    "添付ファイルをこの CLI マシンにダウンロード",
  "Link the bb CLI into a folder on PATH":
    "bb CLI を PATH 上のフォルダーにリンク",
  "Add a source to a project": "プロジェクトにソースを追加",
  "Delete a project source": "プロジェクトソースを削除",
  "Delete a project and all its threads":
    "プロジェクトとそのすべてのスレッドを削除",
  "List prompt history newest first": "プロンプト履歴を新しい順に一覧表示",
  "Print machine-readable JSON output": "機械可読な JSON を出力",
  "Output JSON": "JSON を出力",
  "Skip confirmation prompt": "確認プロンプトをスキップ",
  "Skip confirmation prompts": "確認プロンプトをスキップ",
  "Skip the confirmation prompt": "確認プロンプトをスキップ",
  "Update without asking about running threads":
    "実行中のスレッドについて確認せずに更新",
};
