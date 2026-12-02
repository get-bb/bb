---
kind: instruction
title: bb Guide — Thread inspection
summary: Command reference for listing, inspecting, waiting on, and opening threads.
intent: Document how agents find threads and read their state.
editingNotes: Keep flags accurate against the CLI implementation. Run the json-flag-enforcement and command-output tests after changes.
---
ねじ山検査

読み取り専用コマンドは、サポートされている場合はスレッド ID または --self を受け取ります。

リスト:

  bb thread list                           スレッドの一覧表示
    --project <id>                         プロジェクトでフィルターする
    --environment <id>                     環境でフィルタリングする
    --machine <id-or-name>                 環境が稼働しているマシンでフィルタリングします (エイリアス --host)
    --parent-thread <id>                   親スレッドによるフィルター
    --thread <id>                          このスレッドのみ。不明な ID または削除された ID は除外されます (繰り返し可能、最大 200)
    --archived                             アーカイブされたスレッドのみを表示
    --include-archived                     アーカイブされたスレッドを含める
    --section <id>                         セクションでフィルタリングする
    --unsectioned                          セクション外のスレッドのみを表示
    --include-hidden                       隠しスレッドを含める
    --limit <n> / --offset <n>             スレッドをページ単位で移動します (デフォルトは 200)

  `bb thread count` と同様に、--archived、--include-archived、または --thread ID を渡さない限り、リストにはアーカイブされたスレッドが除外されます。テーブルには ID、タイトル、プロジェクト、およびステータスが出力されます。タイトルには、スレッドのタイトル、最初のプロンプトからのフォールバックタイトル、そして「-」が使用されます。長いタイトルは 60 文字でカットされます。「プロジェクト」にはプロジェクト名が表示されます。個人プロジェクトには「-」が表示されます。完全なスレッドレコードには --json を使用します。

  --limit が別途指定しない限り、リストは 1 ページに 200 スレッドを出力します。ページがいっぱいになると、表の後に次のページの --offset を命名する標準エラー出力に関するメモが続きます。--json はページのみを出力します (SDK: `threads.list({ limit, offset })`、`limit` が必要です)。

  bb thread search <query> [--limit <1-50>]
                                             Search threads and messages
  bb thread history <id>                   プロンプト履歴をリストする

  bb thread count                          スレッドをリストせずにカウントする
    --status <status>                      このステータスのスレッドの数: 保留中、アイドル状態、開始中、アクティブ、停止中、エラー
    --host <id>                            このマシン上に環境があるスレッドを数える
    --provider <id>                        このプロバイダーで実行されているスレッドの数
    --project <id>                         このプロジェクトのスレッドを数える
    --parent <id|none>                     1 つのスレッドの子をカウントするか、親のないスレッドの場合は「なし」をカウントします。
    --by <dimension>                       ホスト、プロバイダー、またはプロジェクトごとに数をグループ化する

  カウントはデータベース内で行われるため、スレッドをリストして行をカウントする代わりにこれを使用します。`bb thread list` は境界のあるウィンドウをページングし、カウントを誤ります (SDK: `threads.count({ status, hostId, providerId, projectId, parentThreadId, groupBy })`)。アーカイブされたスレッド、削除されたスレッド、および非表示のスレッドは除外されます。--by を指定しない場合、コマンドは 1 つの数値を出力します。--by を使用すると、グループごとの数 (「-」の下にホスト/プロバイダー/プロジェクトグループがないスレッド) の後に合計が出力されます。

セクション:

  bb thread section list
  bb thread section create <name>
  bb thread section rename <id> <name>
  bb thread section delete <id> [--yes]

検査:

  bb thread context [id]                   記録されたコンテキストの使用状況と利用可能な内訳を表示 (--self、--json)
  bb thread commands [id]                  スレッドのエージェントがアドバタイズしたスラッシュコマンドをリストします (--self、--json)
  bb thread options [id]                   エージェントが報告するセッションオプションを現在の値 (--self、--json) とともにリストします。
    --set <option=value>                   値を選択し、スレッドの次のターンに適用します (繰り返し可能)
    --clear <option>                       まだ適用されていない選択肢を削除します (繰り返し可能)
  bb thread show [id]                      スレッドの詳細とプルリクエストのステータスを表示する
    --self                                 ターゲットの現在のスレッド

  利用可能な場合、アタッチされた環境ブランチのプルリクエストステータスを表示します。`Provider:` はスレッドのエージェントプロバイダーです。`Model:` と `Reasoning level:` はスレッドの次のターンで使用されるものです。`bb thread update --model` からのスティッキーな選択、それ以外の場合は最後のターン、それ以外の場合はプロジェクトのデフォルトです。`--json` は、サービス層と許可モードを `executionOptions` (モデルが解決されない場合は `null`) として出力します。アーカイブされたスレッドのステータス行には、`Status: idle (archived 11/6/2026, 4:18:02 PM)` のようにアーカイブ時刻が示されます。status のみが実行状態であるため、`--json` の `thread.archivedAt` を確認します。スレッドの git ステータスを読み取り、`bb git status|diff <environment-id>` との差分を取得します。`--json` は、環境 ID を `environment.id` として出力します。非推奨の `--work-status`、`--git-diff`、`--diff-target`、`--diff-sha`、および `--diff-merge-base` フラグは引き続き実行され、それらを置き換える `bb git` コマンドが出力されます。

  `thread context` は、プロバイダー要求を開始せずに、保存された最新のコンテキスト測定値を読み取ります。`--json` は `{ usage: ... }` を出力します (使用できない場合は `null`)。クロードコードには、入手可能な場合は推定内訳が含まれています。他のプロバイダーは合計を報告します。プロバイダーがセッションの累積コストを報告すると、`usage.cost` は `{ amount, currency }` になります。`compactExpiredCache` 実験がオンの場合、`usage.compactionOfferAt` は、このコンテキストに対するプロバイダーのプロンプトキャッシュが期限切れになるときです (クロードコードと Pi レポートのキャッシュ有効期間)。その後、`bb thread tell --compact-first` はキャッシュされていないコンテキストの再読み取りを回避します。

  `thread commands` は、現在のセッションに対してアドバタイズされたスラッシュコマンドをリストします。ACP エージェントとクロードコードはこれらをライブで報告するため、エージェントがリストを送信するまでリストは空です。`bb project commands` には、スレッドが開始される前にクロードコードのコマンドもリストされます。`thread options --set` は、オン/オフオプションとして `true` または `false` を受け取ります。`bb provider models <provider>` は、モデルが宣言するオプションをリストします。

  bb thread log [id]                       スレッドイベントログを表示
    --self                                 ターゲットの現在のスレッド
    --format <format>                      出力形式: json、最小限、冗長
    --limit <count>                        最大エントリ数: json のイベント (古い順、デフォルトは 100)。
                                           ユーザーメッセージは最小限/詳細に変わります（新しい順、デフォルトは 20、最大 100）
    --after-seq <seq>                      シーケンス番号の後にページ付けする (json のみ)
    --all                                  すべてのエントリをページングしてスレッド全体を出力します
    --message <seq>                        1 つのメッセージを出力する
    --context <count>                      --message を使用すると、その周りにこの数のメッセージも出力します (最大 20)

  人間の形式は、古い履歴が省略された場合に通知で終了します。--json は、出力されたページを超えてさらに多くのイベントが存在する場合に標準エラー出力で警告します。人間形式の --all は、一貫した履歴スナップショットを追跡し、ページ分割されたグループコンテンツを結合します。アペンドはその散歩の外に留まります。履歴の編集によってコマンドが無効になった場合は、コマンドを再実行します。

  bb thread output [id]                    スレッドの最終出力を取得する
    --self                                 ターゲットの現在のスレッド

  bb thread wait <id>                      スレッドのステータスまたはイベントを待機します (デフォルトは --status アイドル)
    --status <status>                      この状態になるまで待ちます
    --event <type>                         このイベントタイプを待ちます
    --timeout <duration>                   秒、または単位付きの期間: 90 秒、20 分、4 時間 (デフォルト: 1200 秒 / 20 分)

  終了コード: タイムアウトの場合は 2、引数が無効な場合は 3、エラーを回復するためのキューが何もない状態でスレッドのアイドル状態を待機している場合は 4。失敗したスレッドの再試行がキューに入れられ、それ自体が送信されると、引き続き待機されます。

  子スレッドをフォローするには、ポーリングではなく `bb thread wait <id>` でブロックします。`bb thread show`、`bb thread list --json`、`thread commands`、`thread options` は保存された状態を読み取り、スレッドのタイムラインを構築しないため、長いスレッドでも低コストのままです。`bb thread log` はタイムラインページを構築します。

アプリでスレッドとファイルを開く:

  チャットでは、スレッドを @thread:thr_abc123 として参照し、実際の ID を置き換えます。BB は正しいプロジェクト対応リンクをレンダリングします。スレッド URL を手動で構築しないでください。(bb thread URL をアプリコンポーザーに貼り付けると、同じメンションに変換されます。CLI プロンプトは変換されないため、@thread:<id> を使用します。) 1 つのメッセージを @thread:thr_abc123#msg=42 として参照し、`bb thread search --json` のsourceSeq から番号を取得します。`bb thread log thr_abc123 --message 42` を使用して、それを読むか、コピーされたメッセージリンク (…/threads/thr_abc123#msg=42) を読みます。

  bb thread open <path>                    現在の BB スレッドパネルでファイルを開きます
  bb thread open <thread-id> [path]        オプションでパネルファイルを使用してスレッドを開きます
    --line <number>                        フォーカスする行番号
    --split <placement>                    右、下、左、上、または置換 (デフォルト)
  bb thread pane <action> [thread-id]      最大化、復元、切り替え、スポットライト、またはスポットライトのクリア

  BB スレッド内では、BB_THREAD_ID は現在のスレッドを自動的に選択し、ファイルのみを開く場合はスレッド ID 引数が省略されます。BB スレッドの外側では、最初の引数としてスレッド ID を渡します。ペイン内ですでに開いているスレッドは、複製されずにフォーカスされます。エッジの配置により、8 番目のペインまでのペインが作成されます。8 つのペインでは、フォーカスされたペインが置き換えられます。ペインアクションは、接続されている BB アプリウィンドウにブロードキャストされ、分割ツリーを変更せずに、対応するすでに開いているペインに影響を与え、アクションを受信したクライアントの数を報告します (SDK: `threads.paneAction({ threadId, action })`)。スポットライトはそのペインに焦点を当て、他のペインを暗くします。Clear-Spotlight は焦点を合わせ、分割調光を削除します。アプリコマンド `pane.maximize.toggle` (デフォルト `Mod+Shift+E`) は、フォーカスされた分割ペインを最大化または復元し、`bb settings keyboard set` で元に戻すことができます。パスは、スレッド相対ワークスペースパス、またはターゲットスレッドワークスペース内の絶対パスにすることができます。BB_THREAD_STORAGE の下の絶対パスは、現在のスレッドのスレッドストレージファイルとして開きます。これをユーザー用に作成するマークダウンまたは HTML アーティファクトに使用して、BB IDE で開くようにします。

永続化されたパネルタブ:

  bb thread tabs show <thread-id>
  bb thread tabs set <thread-id> --expected-revision <n> --tabs-json '<json>'

Core Info はプラグイン ID `bb--core` とタブ ID `info` を使用します。Diff は Git プラグイン、プラグイン ID `bb--git`、タブ ID `diff` に属します。従来の `thread-info`、`git-diff`、`core`、`info`、および `core` `diff` エントリは、順序を変更せずに自動的に変換されます。

固定されたプラグインタブは `{ "id": "plugin-fixed:<plugin-id>:<tab-id>", "kind": "plugin-fixed", "pluginId": "<plugin-id>", "tabId": "<tab-id>" }` を使用します。ID は、パーセントエスケープを使用して各プラグイン/タブ ID をエンコードします。プラグインが非表示または無効になっている間、アプリには登録済みの表示タブが表示され、保存された ID が保持されます。SDK は、同じ状態に `threads.tabs.get({ threadId })` と `threads.tabs.update({ threadId, expectedRevision, tabs })` を使用します。選択は各クライアントに対してローカルに維持されます。プラグイン作成者は、プラグインガイドのスレッドサイドパネルタブ画面で登録とナビゲーションの詳細を見つけることができます。
