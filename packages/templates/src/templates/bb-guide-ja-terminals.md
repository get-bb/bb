---
kind: instruction
title: bb Terminal Guide
summary: Managing persistent terminals across thread, environment, and machine scopes, and running one command elsewhere with terminal run.
intent: Help agents route terminal sessions explicitly, manage them by terminal ID, and run one-shot commands on another machine.
editingNotes: Keep scope selectors, run and wait exit codes, and ID-only commands aligned with bb terminal --help.
---
ターミナルコマンド

開発サーバー、監視タスク、REPL、データベースコンソールなど、ユーザーのために存続する必要がある長時間実行コマンドにはターミナルを使用します。端末は実際の永続的な PTY であり、bb UI に表示されます。

List と create には明示的なスコープが 1 つだけ必要です。

  bb terminal list --thread <thread-id>
  bb terminal list --environment <environment-id>
  bb terminal list --machine <id-or-name> [--cwd <path>]

  bb terminal create --thread <thread-id> --command "pnpm dev"
  bb terminal create --environment <environment-id>
  bb terminal create --machine <id-or-name> [--cwd <path>]   (別名: スタート)
    --host <id-or-name>                   --machineのエイリアス
    --title <title>                       表示タイトル
    --id <terminal-id>                    この ID (term_ プラス 10 文字) を使用します。存在する場合は失敗します
    --cols <n>                            初期端子列 (デフォルト: 200)
    --rows <n>                            初期端子行 (デフォルト: 50)
    --attach                              作成後に添付する
    --json                                機械可読出力を出力する

マシン名は明示的なマシン ID に解決されます。デフォルトのスコープはサーバーマシンではなく、--cwd は --machine または --host でのみ有効です。

ターミナルはマシン独自のシェル $SHELL (その後 zsh、bash、sh) を macOS および Linux 上で実行します。Windows では、`pwsh` が PATH にある場合は PowerShell 7、それ以外の場合は Windows PowerShell、それ以外の場合は cmd。そのシェルの構文で --command を記述します。シェルを知らずに引数を指定してプログラムを実行するには、引数を `--` (`bb terminal create --thread <id> -- pnpm test "my file.ts"`) の後に渡します。マシンは、独自のシェルの各引数を引用符で囲みます。`send --enter` が Enter (復帰) を押すと、これらのシェルはすべてこれを受け入れます。ターミナルの終了コードは、すべてのシェルにおけるコマンド自体の終了コードです。

他のすべての操作には端末 ID のみが必要です。また、上記のスコープフラグも受け入れて無視するため、`list` または `create` 用に構築されたコマンドは引き続き実行されます。

  bb terminal show <terminal-id>
  bb terminal attach <terminal-id>        Ctrl-B d で切り離す
  bb terminal send <terminal-id> --text <text> [--enter]
    --stdin                               --text の代わりに標準入力からバイトを読み取ります
  bb terminal resize <terminal-id> --cols <n> --rows <n>
  bb terminal rename <terminal-id> <title>
  bb terminal restart <terminal-id>       それを原子的にシェルに置き換えます。元のコマンドを再実行しません
  bb terminal close <terminal-id> [--if-clean]   （別名：ストップ）
    --if-clean                            ユーザー入力が送信されなかった場合にのみ閉じます。出る
                                          端子が開いたままの場合はゼロ以外

  bb terminal output <terminal-id>
    --since-seq <n>                       シーケンスから出力チャンクを読み取る
    --tail-bytes <n>                      最新の N バイトにバインドされた出力
    --limit-chunks <n>                    最新の N 個のチャンクにバインドされた出力
    --plain                               色と進行状況の再描画を削除したプレーンテキストを出力します。
    --json                                チャンク、nextSeq、truncated、status、exitCode、および closeReason を出力します。

  コマンド終了後も出力は読み取り可能なままになります。マシンは、デーモンが再起動するか、多くの新しい端末が終了するまで、終了した端末のスクロールバックを 30 分間保持します。終了した端末の場合、出力の後に stderr 上の `Terminal <id> exited with code N` が続きます。スクロールバックがなくなると、出力が `terminal_output_unavailable` で失敗し、その理由が表示されます。

  bb terminal wait <terminal-id>
    --exit                                ターミナルが終了するまで待ちます (デフォルト)
    --contains <text>                     新しい出力にテキストが含まれる場合は戻ります
    --regex <pattern>                     新しい出力が正規表現と一致すると返されます
    --since-seq <n>                       このシーケンスから開始します (デフォルト: --contains または --regex の場合は現在の終了、それ以外の場合は 0)
    --from-start                          シーケンス 0 から開始
    --timeout <duration>                  これほど長い時間が経過したら待つのはやめてください。端末は実行を続けます。秒、または単位付きの継続時間: 90 秒、5 分 (デフォルト: 30 秒)
    --poll-interval <duration>            ミリ秒、または単位付きの期間 (デフォルト: 100 ミリ秒で始まり、1 秒に戻ります)
    --max-output-bytes <n>                出力の最後の N バイトを返します (デフォルト: 65536)
    --json                                TerminalId、status、observation、exitCode、closeReason、output、truncated、nextSeq を出力します。

  Wait は、待機が開始された時点からのターミナルの出力をプレーンテキストとして出力し、色と進行状況の再描画を削除してから、標準エラー出力にステータス行を出力します。テキストと正規表現の一致では端末エスケープも無視されるため、`--contains "Local:"` は太字の `Local` と一致します。以下の `terminal run` と同じ終了コードで終了します。

開発サーバーの場合は、以下を推奨します。

  bb terminal create --thread <thread-id> --title "pnpm dev" --command "pnpm dev"
  bb terminal wait <terminal-id> --contains "Local:" --timeout 120

ユーザーが後でログを検査したり、ページを更新したり、プロセスを停止したりする必要がある場合は、存続期間の長いサーバーを 1 回限りのフォアグラウンドコマンドとして実行しないでください。

コマンドを実行して結果を取得する

現在のワークスペースのコマンドには独自のシェルを使用します。`bb terminal run` を使用すると、別のマシンまたは別の環境でコマンドを実行し、その出力と終了コードを 1 回の呼び出しで取得できます。`create` と同じスコープフラグを受け取ります。

  bb terminal run --machine <id-or-name> --cwd <path> -- <program> [args...]
  bb terminal run --environment <environment-id> -- <program> [args...]
    --contains <text>                     出力にテキストが含まれたら戻ります
    --regex <pattern>                     出力が正規表現と一致すると戻ります
    --timeout <duration>                  これほど長い時間が経過したら待つのはやめてください。コマンドは実行を継続します (デフォルト: 30 秒)
    --max-output-bytes <n>                出力の最後の N バイトを返します (デフォルト: 65536)
    --id <terminal-id>                    この ID (term_ プラス 10 文字) で実行します。再試行すると 2 回実行されずに失敗します
    --title <title>                       ターミナルのタイトル (デフォルト: コマンド)
    --cols <n>, --rows <n>                作成に関しては
    --json                                ターミナルウェイト--jsonと同形状

プログラムとその引数を `--` の後に渡します。マシンは、`terminal create -- ...` と同様に、それらをシェルとして引用します。パイプには `sh -c '...'` (またはマシンのシェル) を記述し、`&&` を記述します。コマンドは新しいターミナルで実行されるため、bb UI に表示され、他のターミナルコマンドはその ID に対して機能します。PTY で実行されます。stdout と stderr は 1 つの出力にインターリーブされて到着し、色と進行状況の再描画はそこから削除され、ページまたはプロンプト (`git log`、`npm init`) のコマンドは入力を待ちます。`git --no-pager` またはコマンドの非対話型フラグを使用します。

実行と待機は同じ終了コードで終了します。

  the command's exit code                 終了しました
  0                                       --contains または --regex が一致しました。まだ実行されている可能性があります
  1                                       テキストが表示される前に終了したか、終了する前に端末が閉じられました
  124                                     --timeout の後も実行中

戻ってもコマンドは停止しません。標準エラー出力に出力された `bb terminal wait` 行を続行するか、`bb terminal close <terminal-id>` で停止するか、`bb terminal output <terminal-id>` ですべての出力を読み取ります。マシンが終了したコマンドの出力を破棄した後も、wait は `output` null の終了コードを報告します。結果が出力されずに実行が失敗した場合は、再度実行する前に同じスコープ内の `bb terminal list` をチェックするか、再試行で 2 回実行できないように `--id` を渡します。

アプリでは、ターミナル内の検索 (`terminal.find`、macOS では Cmd+F、他の場所では Ctrl+Shift+F) で、フォーカスされたターミナルのスクロールバックを検索します。Enter キーと Shift+Enter キーで一致の間を移動し、Match Case で大文字と小文字の区別を切り替え、Escape キーで検索を閉じてフォーカスを返します。「設定」→「キーボード」または `bb settings keyboard set terminal.find <shortcut>` で再バインドします。SDK の `system.updateKeyboardSettings` は同じコマンド ID を受け入れます。

ターミナル URL とファイルパスは、macOS では Cmd を押しながらクリックするか、他の場所を Ctrl を押しながらクリックするか、タッチスクリーンをタップして開きます。`path:line` や `path:line:column` などの出力されたファイルパスは、端末のマシン上の bb のファイルビューアで開きます。相対パスは、レポートされる場合はシェルの OSC 7 作業ディレクトリを使用し、それ以外の場合はセッションの初期ディレクトリを使用します。引用符で囲まれたパスにはスペースが含まれる場合があります。
