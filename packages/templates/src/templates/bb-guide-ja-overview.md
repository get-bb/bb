---
kind: instruction
title: bb Guide Overview
summary: System overview and chapter index for the bb CLI guide.
intent: Orient agents to bb core concepts and help them find the right guide chapter.
editingNotes: Keep this concise. Concepts only — command details belong in chapter files.
---
bb は、複数のエージェントを管理するためのエージェントオーケストレーションツールです。

中心となる概念:

- プロジェクト — リポジトリに対応します。すべてのスレッドはプロジェクトに属します。
- スレッド — 単一エージェントの会話。作業の基本単位。
- 環境 — スレッドが実行される場所。種類: プロジェクトのチェックアウトまたは分離されたワークツリー。複数のスレッドが環境を共有できます。
- マシン — プロジェクトソースとスレッド環境が存在する実行ホスト。
- ターミナル — スレッド、環境、またはマシンパスをスコープとする永続的な PTY セッション。開発サーバーなどの長時間実行されるコマンドにはターミナルを使用し、別のマシンで 1 つのコマンドを実行し、その出力と終了コードを取得するには `bb terminal run` を使用します。
- プロバイダー — スレッドを動かすエージェントバックエンド (例: codex、claude-code)。各プロバイダーは異なるモデルをサポートしています。

スレッドには親子関係を持つことができます。親は子を調整し、完了、失敗、または中断されたときにライフサイクル通知を受け取ります。親のないスレッドは、ユーザーによって直接管理されます。

スレッド環境内で自動的に設定されるコンテキスト変数:

- BB_PROJECT_ID — 現在のプロジェクト
- BB_THREAD_ID — 現在のスレッド
- BB_ENVIRONMENT_ID — 現在の環境
- BB_CLI — デーモン管理の `bb` 実行可能ファイルへの絶対パス (単独の `bb` が間違っている場合はこれを推奨します。公式エントリポイントも再実行します)

スレッドの外では、CLI は http://127.0.0.1:38886 を対象とします。意図的にデフォルト以外の対象を使う場合に限り、BB_SERVER_URL (および BB_HOST_DAEMON_PORT) を設定してください。

`bb status` を実行して、現在のコンテキスト (解決されたプロジェクト ID とスレッド ID) を確認します。bb サーバーが応答しない場合 (`server_unreachable`)、またはコンテキストのプロジェクトやスレッドが見つからない場合 (`context_not_found`) は、ローカルで解決できるコンテキストを出力したうえでゼロ以外の終了コードで終了します。有効なプラグインが実行されていない場合 (BB アップグレード後に互換性がない、ロードに失敗した、または見つからない) にも警告します。詳細は `bb plugin list` で確認してください。

すべてのコマンドは `--json` による機械可読出力に対応しています。`--json` 指定時に失敗すると `{"ok": false, "error": {code, message, hint}}` が標準出力に出力されます。各コマンドの出力形式は `bb guide json` に一覧があります。

CLI は英語と日本語で利用できます。コマンドの前に `--lang ja` を渡すか (たとえば、`bb --lang ja --help`)、`BB_LANG=ja` を設定します。明示的な指定がなければ、CLI は `LC_ALL`、`LC_MESSAGES`、`LANG` の順に参照し、それでもなければ英語に戻ります。

インラインではなく、ファイルから長いテキストまたは複数行のテキストを渡します: `bb thread tell <id> --message-file <path>` および `bb thread spawn --prompt-file <path>` (標準入力には `-` を使用)。二重引用符内では、bb がメッセージを確認する前にシェルが `backticks` および `$(...)` を実行します。

`bb voice transcribe <path>` を使用して、添付されたボイスメモなどの音声ファイルを文字起こしします。`bb settings ai-services` で選択された音声サービスを使用します。`bb guide customization` には、そのサイズ制限がリストされています。

コマンドが失敗した場合は、エラー全体を読み取ります。bb は、最も近いコマンドまたはオプション、現在のプロジェクト、スレッド、またはマシン ID を入力して追加するフラグ、および使用法の行を出力します。`bb guide commands <group>` は、グループ内のすべてのコマンドとそのオプションを 1 ページにリストします。失敗は引数値なしで <dataDir>/logs/cli-errors.jsonl に記録されます。`bb diagnostics cli-errors [--since 7d] [--clear]` はそれを集計または削除し、BB_CLI_ERROR_LOG=0 はログをオフにします。

リポジトリを bb ワークツリーで動作させるには、リポジトリレベルの `.bb-env-setup.sh` フックと `.bb-env-teardown.sh` フックに対して `bb guide environments` を実行します。エージェントの動作をカスタマイズするデータディレクトリとワークスペースファイルに対して `bb guide agent-configuration` を実行します。

コマンドの詳細については、`bb guide <chapter>` を実行してください。

  threads              スレッドの生成、ハンドオフ、フォーク、および編集
  thread-inspection    スレッドの一覧表示、検査、待機、オープン
  thread-messaging     メッセージ、インタラクション、キューに入れられたメッセージ
  thread-lifecycle     停止、クリア、再試行、アーカイブ、削除
  environments         環境ライフサイクルのフック、操作、コミット、マージ
  agent-configuration  AGENTS.md とエージェントを形成するスキルファイル
  providers            プロバイダーとモデルの検出
  projects             プロジェクトの作成・参照・更新・削除とソース
  machines             実行マシンの一覧表示とターゲット設定、サーバーの移動
  terminals            サポートされているすべてのスコープにわたる永続的な PTY セッション、
                       別のマシンで 1 つのコマンドを実行する
  browser              実験的な組み込みブラウザタブとコントロールリース
  customization        テーマ、サーバーベースの設定、キーボードショートカット、
                       サイドバー設定、ホストファイル、音声
  plugins              プラグイン、プラグインマーケットプレイス、バンドルのインストール
                       プラグインとその提供された bb コマンド
  json                 --json コントラクト: 出力形状とエラーエンベロープ
  commands [group]     すべてのコアコマンドが 1 ページにあります。オプションのグループを追加する
