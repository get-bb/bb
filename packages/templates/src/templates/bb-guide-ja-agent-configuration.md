---
kind: instruction
title: bb Guide — Agent Configuration
summary: User and workspace files that customize agent instructions and skills.
intent: Document the user and workspace files that shape agent behavior for threads.
editingNotes: Keep accurate against the server's agent-instructions reader and skill loader.
---
エージェントの構成

bb は、アプリデータディレクトリおよびプロジェクトの .bb/ ディレクトリからエージェント構成を読み取ります。これらのファイルは、プロバイダーがサポートするスレッドでエージェントがどのように動作するかを決定します。

ユーザー説明書 (<dataDir>/AGENTS.md):

  AGENTS.md ファイルを bb データディレクトリ (通常は ~/.bb/AGENTS.md) に追加して、すべてのプロジェクトのすべてのプロバイダー支援スレッドにデフォルトのユーザーレベルの指示を与えます。bb は <dataDir>/AGENTS.md を読み取り、プロバイダーセッションの開始時にすべてのプロバイダーのスレッドシステムプロンプトにその内容を追加します。

ワークスペースの説明 (.bb/AGENTS.md):

  .bb/AGENTS.md ファイルをワークスペースに追加して、そこで実行されるすべてのスレッドにリポジトリ固有の指示を与えます。bb は <workspace>/.bb/AGENTS.md を読み取り、プロバイダーセッションの開始時に <dataDir>/AGENTS.md 命令の後に、すべてのプロバイダーのスレッドシステムプロンプトにその内容を追加します。git を使用して追跡し、新しい管理ワークツリーにそれを含めます。

  上記の正確な data-dir および workspace-root .bb/ の場所からのみ、複数の AGENTS.md のみが読み取られます (bb は親ディレクトリを参照しません)。空のファイルは無視されます。これは、プロバイダ固有の命令ファイルとは別の、bb 独自のプロバイダに依存しない命令挿入です。Codex はリポジトリルート AGENTS.md を読み取ります。クロードコード 2.1.277 以降では、プロジェクトまたは祖先 CLAUDE.md または CLAUDE.local.md が優先されない場合にも AGENTS.md を読み取ります。AGENTS.md サポートが組み込まれていない古いクロードコードバージョンとセッションでは、依然として CLAUDE.md が必要です。

スキル (.bb/skills/):

  スキルは、bb がスレッドに挿入し、スラッシュコマンドとしてエージェントに公開する再利用可能な命令ファイルです。プロジェクトスキルをワークスペースの .bb/skills/<name>/SKILL.md の下に配置します。各 SKILL.md には、`name` (小文字、ハイフンで区切られ、ディレクトリと一致する) と `description` を含む YAML 前部分があり、その後に命令本体が続きます。

  bb は 3 つのソースからスキルを解決し、優先順位が高くなります。

    plugin     バンドルされた BB ガイドを含む、有効なプラグインのスキル。
    user       <dataDir>/スキル (例: ~/.bb/skills)。
    project    <workspace>/.bb/スキル。

  プロジェクトスキルは、同じ名前のユーザーまたはプラグインスキルをオーバーライドします。1 つのソース内の同じ名前を持つ 2 つのスキルが衝突し、両方ともドロップされます。

  ユーザースキルルート、ディレクトリ、および SKILL.md エントリはシンボリックリンクである場合があります。プロジェクトのスキルとコマンドのリンクは、ワークスペースまたはリポジトリの境界内にとどまる必要があります。挿入されたスキルツリー内のサポートファイルは、通常のファイル/ディレクトリである必要があります。ルート間で名前と同一の SKILL.md コンテンツを共有するスキルのリストは折りたたまれます。異なるコンテンツや異なる名前は区別されます。既存の ID は引き続き元の登録に対応します。リンクされた登録は読み取り専用です。Codex は、アクティブなターンをステアリングするときを含め、選択されたスキルを構造化された名前/パス入力として受け取ります。

  `bb skill list` を使用して、インストールおよび検出されたスキルを検査し、不透明なスキル ID をコピーします。`bb skill show|files <skill-id>` はその正確なスキルを読み取ります。`bb skill show <skill-id> --json` は、`bb skill update <skill-id> --revision <sha256>` が必要とするリビジョンを返します。`bb skill delete <skill-id>` と更新は、編集可能なユーザー所有のスキルに制限されます。これらのワークスペーススコープのコマンドは、デフォルトで `BB_PROJECT_ID` に設定され、次に個人プロジェクトになります。別のワークスペースが必要な場合は、`--project` または `--environment` を渡します。

  `bb skill search [query]` を使用して skill.sh を参照します (トレンドをリストするクエリはありません。`--page` は 0 から始まり、`--per-page` のデフォルトは 24 です)。 JSON `installs` は `ranking` ウィンドウをカウントします。`lifetimeInstalls` は null の可能性があります。`bb skill registry detail <registry-skill-id>` を使用してメタデータと制限されたファイルのプレビューを検査し、`bb skill install <registry-skill-id>` を使用して正規のレジストリ ID を bb ユーザースキルにインストールします。レジストリコマンドはサーバー全体に適用され、ワー​​クスペースセレクターを受け入れません。

  `bb skill install-cli-skills` を使用して、bb の組み込み CLI スキルをマシンのグローバルエージェントスキルルート (`~/.agents/skills` および `~/.claude/skills`) にコピーし、bb の外部で実行されているエージェントがそれを駆動できるようにします。`--machine <id-or-name>` (繰り返し可能、サンドボックスに必要) を渡さない限り、接続されているすべての永続マシンにインストールされます ([設定] → [スキル] も同じアクションです)。マシンは個別にインストールされるため、コマンドは各マシンの結果を報告し、失敗したマシンがある場合はゼロ以外で終了します。インストールすると、以前にインストールされた同じスキルのコピーが置き換えられ、他のスキルはそのまま残ります。`bb skill cli-skills-status` は、各マシンがインストールされているか、古いか、欠落しているか、または不明 (切断または到達不能) かどうかを報告します。

  スキル作成スキルを使用して、スキルを作成し、反復処理します。

BBガイドプラグイン:

  デフォルトで有効になっている BB ガイドプラグインは、BB の紹介と、bb-cli、bb-plugin-authoring、skill-creator、およびpublish-a-pluginのスキルを所有します。設定 → インストールされたプラグイン → BB ガイドでは、概要、マスタースキルスイッチ、およびスキルごとに 1 つのスイッチが公開されています。デフォルトはすべて true です。使用：

    bb plugin config bb-guide set introduction false
    bb plugin config bb-guide set skills false
    bb plugin config bb-guide set bbCli false
    bb plugin config bb-guide set pluginAuthoring false
    bb plugin config bb-guide set skillCreator false
    bb plugin config bb-guide set submitPlugin false   # プラグインの公開

  変更は、次にエージェント構成が組み立てられるときに適用されます。既存の会話テキストが消去されたり、個別にインストールされたコピーが無効になったりすることはありません。
