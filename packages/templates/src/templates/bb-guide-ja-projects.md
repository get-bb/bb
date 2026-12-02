---
kind: instruction
title: bb Guide — Projects
summary: Command reference for project CRUD, attachments, sources, and folders.
intent: Provide complete project command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---
プロジェクトコマンド

プロジェクトはコードリポジトリにマップされます。すべてのスレッドはプロジェクトに属します。

  bb project list                         通常のプロジェクトをリストアップする
    --include-personal                    個人的なプロジェクトも含めて
  bb project discover                     最近使用した Git リポジトリを検索する
    --machine <id-or-name>                スキャンするマシン (デフォルト: ローカル)
    --host <id-or-name>                   --machineのエイリアス
  bb project history <id>                 プロンプト履歴をリストする
  bb project reorder <id>                 サイドバーで並べ替える
    --after <id>                          前のプロジェクト、または省略して開始
    --before <id>                         次のプロジェクト、または終了の場合は省略します
  bb project create --name "..." [options]
    --root <path>                         プロジェクトのソースパス
    --machine <id-or-name>                接続されたマシンへのパスをバインドする
    --host <id-or-name>                   --machineのエイリアス

  明示的なマシン/ホストセレクターは、正確な ID または明確な名前を受け入れ、--root をそのマシンにバインドします。セレクターを省略すると、既存のローカル CLI マシンフォールバック (通常はサーバーマシン) が保持されます。

  bb project show <id>                    プロジェクトの詳細を表示
    Personal を検査するための proj_personal を受け入れます。
  bb project update <id>                  プロジェクトを更新する
    --name <name>                         新しい名前

  bb project delete <id>                  プロジェクトとすべてのスレッドを削除します
    --yes                                 確認をスキップする

グローバルプロンプト履歴:

  bb prompt-history list [--cursor <cursor>] [--limit <number>]

  プロジェクトおよびスレッド全体で受け入れられたプロンプトを最新のものから順にリストします。返されたカーソルを通過させて、次のページから続行します。

  プロンプト履歴では、256 KiB を超えるプロンプトは省略されます。

発見：

  bb project branches <id> --host <id>   マシンソースのブランチをリストする
  bb project paths <id>                   ワークスペースのパスを検索する
  bb project files <id>                   ワークスペースファイルのリストを表示する
  bb project content <id> <path>          ファイルの内容を読み取ります（バイナリはbase64です。
                                          --json は contentEncoding を報告します)
  bb project commands <id> --provider <id>
                                          List commands and skills
    --machine <id-or-name>                ターゲットプロジェクトのソースマシン
    --host <id-or-name>                   --machineのエイリアス
    --environment <id>                    ターゲット環境のワークスペース

  マシン/ホストおよび環境セレクターは相互に排他的です。環境は、独自のマシンとワークスペースを選択します。それ以外の場合は、明示的なマシンがそのマシンのプロジェクトソースを選択します。両方を意図的に省略すると、サーバーマシンのプロジェクトソースにフォールバックします。

  個人ファイルアクセス (`paths`、`files`、`content`) には、Personal に属する明示的な --environment <id> が必要です。Personal にはデフォルトのプロジェクトソースがありません。選択した環境の準備ができている必要があります。

  パスとファイルの検索では、ローカルおよびグローバルの除外を含む Git 無視ルールが尊重されます。追跡されたファイルと無視されていない非追跡ファイル (隠しファイルを含む) は引き続き検索可能です。非 Git ワークスペースはファイルシステムのリストを使用します。無視されたファイルを含むリストには `bb file list|paths` を使用します。

添付ファイル:

  bb project attachment upload <id>       CLI マシンからバイトをアップロードします
    --client-file <path>                  この CLI マシンで読み取られたパス
    --filename <name>                     添付ファイル名のオーバーライド
    --mime-type <type>                    MIME オーバーライド (それ以外の場合は推論)
  bb project attachment download <id> <attachment-path>
    --client-file <path>                  この CLI マシンの宛先

  アップロードではマルチパートバイトが使用され、サーバー管理の添付ファイル DTO が返されます。その相対 `path` をスレッド --file/--image 入力に渡します。スレッド --file および --image は、絶対パスとファイル URL を CLI マシンから自動的にアップロードします。相対値は既存のサーバー接続パスのままです。アップロードはファイルごとに 35MB に制限されます。image/heic および image/heif のアップロードは、レンダラーまたはプロバイダーがデコードできないため拒否されます。最初にそれらを JPEG または PNG に変換します。プロジェクトの添付ファイルを一覧表示または削除するコマンドはありません。

出典:

  プロジェクトには複数のマシンローカルパスソースを含めることができます。

  bb project source add <projectId>       ソースを追加する
    --path <path>                         ローカルパス
    --clone                               プロジェクトの Git リモートのクローンを作成する
    --remote-url <url>                    --clone の Git リモートオーバーライド
    --target-path <path>                  --clone の宛先オーバーライド
    --machine <id-or-name>                ターゲットマシン(--hostはエイリアス)
    --default                             デフォルトのソースとして設定

  明示的なプロジェクトソースセレクターでは、接続されたマシンに名前を付ける必要があります。セレクターを省略すると、プロジェクト作成時と同じローカル CLI マシンフォールバックが保持されます。

  bb project source update <projectId> <sourceId>
    --path <path>
    --default

  bb project source delete <projectId> <sourceId>

  ライブプロジェクトでは、少なくとも 1 つのソースを保持する必要があります。削除が保留中のプロジェクトは、最後のソースを削除する可能性があります。

フォルダー:

  フォルダーは、マシンのチェックアウトの外側にある追加の既存のディレクトリであり、そのマシン上のプロジェクトのすべてのスレッドが読み書きできるものです (兄弟リポジトリ、共有データ、またはドキュメントチェックアウト)。

  bb project folder list <projectId>      メインフォルダーをリストし、次に
                                          追加フォルダー (--json: 追加フォルダーのみ)
  bb project folder add <projectId> <path>
                                          Add an absolute folder path
  bb project folder update <projectId> <path-or-id> <new-path>
                                          Point a folder at another path
  bb project folder remove <projectId> <path-or-id>
                                          Remove a folder
    --machine <id-or-name>                チェックアウトを変更するマシン
                                          (--host はエイリアスです。デフォルト: ローカル CLI マシン)

  フォルダーはコンピューター上に存在する必要があり、チェックアウト、フォルダー内、フォルダーを含むものであってはなりません。bb は各ターンの前にリストを読み取るため、フォルダーを追加、変更、または削除すると、実行中のスレッドの次のターンでの書き込みアクセスが変更されます。エージェントの指示には、各フォルダーとそれが git リポジトリであるかどうかがリストされます。これらはエージェントセッションの開始時に書き込まれるため、実行中のセッションでは、それ以降に追加または削除されたフォルダーに名前が付けられる場合があります。マシン上で欠落しているフォルダーは、手順内で欠落としてマークされ、書き込み可能なフォルダーから除外され、スレッドのタイムラインで 1 回報告されます。

  書き込みアクセスは、各プロバイダー独自の制御によって強制されます。Claude Code と Codex は、サンドボックス内のフォルダーを許可します。ACP エージェントは、エージェントがサポートしている場合、それらを追加ディレクトリとして受け取ります。セッションを復元できるエージェントは、リストが変更される次のターンの前に再構築され、bb は編集受け入れでリスト外への ACP ファイルの書き込みを拒否します。それ以外の場合、ACP エージェント独自のツールは、そのエージェントの権限によって管理されます。Pi はフルアクセスで実行されるため、リストはそれを通知するだけです。

  環境プロバイダーは、独自の環境のフォルダー (`Environment.additionalPaths`、`bb environment show` のフォルダー行) を追加できます。これらは、その環境内のスレッドのプロジェクトのフォルダーに参加します。フォルダーはプロジェクトフォルダーを置き換えることができます (`replaces`、フォルダー行に「プロジェクトフォルダーを置き換える」と表示されます)。その環境内のスレッドはその共有フォルダーを取得しなくなります。`{"branch":{"kind":"default"},"folders":["/abs/folder"]}` で作成されたワークツリー環境は、リストされた各フォルダーの git リポジトリのワークツリーをスレッドのブランチのメインワークツリーの隣に作成し、そのフォルダーをワークツリーで置き換えます。各フォルダーワークツリーは、メインワークツリーの前に、リストされている順序で独自の .bb-env-setup.sh を 1 回実行し、メインワークツリーの後に .bb-env-teardown.sh を実行します。
