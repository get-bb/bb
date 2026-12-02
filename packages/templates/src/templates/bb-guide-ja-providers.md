---
kind: instruction
title: bb Guide — Providers
summary: Command reference for discovering providers and models.
intent: Provide complete provider command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---
プロバイダーコマンド

プロバイダーはエージェントバックエンド (例: codex、claude-code) です。それぞれがサポートするモデルが異なります。

  bb provider list [--machine <id-or-name> | --environment <id>]
                                          List available providers
  bb provider models [providerId] [--machine <id-or-name> | --environment <id>]
                     [--project <id>]
    [--selected-model <model-id>]
                                          List models for a provider

どのプロバイダーまたはモデルを使用するかわからない場合は、スレッドを生成する前にこれらを使用してください。`--host` は `--machine` のエイリアスです。環境がすでにそのマシンを選択しているため、マシンセレクターと環境セレクターは相互に排他的です。セレクターが指定されていない場合、両方のコマンドは意図的にサーバーマシンを検査します。`bb guide threads` は、`bb thread spawn` がデフォルトのプロバイダーとモデルを選択する方法を説明します。

一部のプロバイダーは、実行されるディレクトリからモデルとオプションを読み取ります (Pi や opencode のプロジェクトレベルのエージェントなど)。 `--environment` は、プロバイダーがその環境のディレクトリ内で報告する内容をリストします。`--project` は、選択したマシン上のプロジェクトのチェックアウトで報告される内容をリストします。これは、そのプロジェクト内の新しいスレッドが提供される内容です。`--environment`と組み合わせることはできません。他のプロバイダーは、すべてのディレクトリに対して同じ答えを返します。

プロバイダーのモデルがオプション (モード、オン/オフスイッチ) を宣言すると、`bb provider models` はそれらを ID、値、デフォルトとともにテーブルの下にリストします。`--json` はモデルごとに `sessionOptions` として保持されます。`bb thread spawn --option <id>=<value>` では作成時の値を選択し、`bb thread options --set <id>=<value>` では既存のスレッドで値を選択します。モデルは一部の値 (オン/オフオプションの `fixed: true`、または短い `values` リスト) のみを受け入れることができます。`--model` のないスポーンは、選択したオプションに適合するモデルで開始され、`--model` がそれらとともに実行できないスポーンは、実行できるものの名​​前で拒否されます。

サービス層はプロバイダー定義の ID です。`bb provider list --json` は、各プロバイダーの `serviceTiers` ({id, label, description?}) をレポートします。`default` は常にプロバイダーの標準レベルを意味します。モデルによってそのリストが絞り込まれる場合があります。`bb provider models` はサービス層列を示し、`--json` はモデルごとに `supportedServiceTiers` を報告します (プロバイダーがモデルごとの層をレポートしない場合は存在しません。この場合、モデルはプロバイダーがリストするすべての層を受け入れます)。層 ID を `--service-tier` に渡します。プロバイダーがリストしていない層は拒否されます。

モデルは、マシンに最後に保存されたリストからの回答をリストします。1 分以上前のリストに対するリクエストはバックグラウンドで更新を開始し、リストが変更されると開いているモデルピッカーが更新されます。したがって、沈黙期間後の最初のリクエストでは、数時間前のリストが返される可能性があります。更新が失敗し続けるかタイムアウトが続くプロバイダーは、最後に保存されたリストから応答し続けます。

リストを提供できない場合、bb provider models は、失敗したプロバイダー、失敗コード、および基になるホストメッセージを標準エラー出力に出力し、空のカタログを標準出力にレポートします。モデルピッカーでは、概要行の下に同じ基礎メッセージが表示されます。

プロバイダーの有効化と無効化

「設定」→「プロバイダー」でエージェントを管理します。「設定」→「プラグイン」でプロバイダープラグインをインストールします。

  bb provider disable <id>
  bb provider enable <id>
  bb provider list --all

無効にすると、ピッカーと通常のリストから 1 つのプロバイダーが非表示になり、新しいセッションとターンが拒否されます。CLI、プラグイン、兄弟、スレッド履歴が保存されます。飛行中のターンは終了できます。また、Enable は、他のプロバイダーの個別のオプトアウトを維持しながら、必要に応じて提供するプラグインを有効にします。リスト --all は、無効なプラグインを含むグローバルカタログを、マシン/環境セレクターなしで表示します。SDK: Providers.catalog() および Providers.setEnabled({ ProviderId, Enabled })。有効にすると自動検出が復元されるため、インストール専用エージェントは CLI がインストールされている場所にのみ再度表示されます。デフォルトを無効にすると、その選択がクリアされます。新しいスレッドは、最後に使用したプロバイダーが無効になっているプロジェクトを含め、保存された順序で次に有効になっているプロバイダーを使用します。明示的または既存のスレッドの選択がサイレントに切り替わることはありません。

プロバイダーネイティブメモリは、[設定] → [プラグイン] → [コーデックスプロバイダー] および [設定] → [プラグイン] → [クロードコードプロバイダー] ページで、または `bb plugin config provider-codex set memoryEnabled false` および `bb plugin config provider-claude-code set memoryEnabled false` を使用して制御できます。Codex メモリは、リコール (`memories.use_memories`) と将来の生成 (`memories.generate_memories`) の両方を制御します。クロードコードメモリは、ネイティブ自動メモリの読み取りと書き込みを制御します (`autoMemoryEnabled`)。どちらの設定もデフォルトでオンになり、プロバイダースレッドが開始、再開、またはフォークされたときに適用されます。アクティブなターンを中断することはありません。これらの設定は、アプリにバンドルされている公式プラグインである bb のオプションのメモリプラグインとは別のものです。

プロバイダーネイティブのサブエージェントは、これらのプロバイダーページで無効にすることもできます。Codex はネイティブのマルチエージェント機能を失い、Claude Code はネイティブのタスクツールを失います。環境設定はデフォルトでオフになっており、プロバイダースレッドが開始、再開、またはフォークされたときに適用されます。プロバイダーのグローバル構成は変更されません。

Claude Code のネイティブワークフローツールは、プロバイダーページで個別に無効にすることができます。この設定もデフォルトでオフになっており、新しく開始、再開、またはフォークされたプロバイダーセッションに適用されます。クロードコードプラグイン設定 (`disable1MContext`、`chromeEnabled`、`artifactsEnabled`、`sandboxEnabled`、`fullAccessApprovalsEnabled`、`commandDescriptionsEnabled`) は `bb plugin config provider-claude-code set <key> <value>` で設定され、claude-code-provider スキルに文書化されています。

プロバイダーの過負荷、サーバーまたは接続エラー、サブスクリプションウィンドウの制限後の自動再試行は、バンドルされているプロバイダー再試行プラグイン (`bb provider-retry status`) によって行われます。`bb guide plugins`を参照してください。失敗したターンを手動で再試行するには、`bb thread retry` を使用します。

Grok Build (プロバイダー acp-grok、grok CLI) は常にリストされます。他の既知の ACP エージェントは、CLI がホストにインストールされると自動的に表示されます。たとえば、opencode、omp、Hermes の hermes CLI、Antigravity CLI の agy、または PATH の fx は、プロバイダー acp-opencode、acp-omp、acp-hermes-agent、acp-antigravity、または acp-fx として表示されます。acp-provider スキルは、OpenCode の起動設定、OpenCode Go の使用法、およびエージェントごとの圧縮サポートをカバーします。

bb は、Codex、Claude Code、Pi、OpenCode、omp、Grok Build、Hermes Agent のネイティブユーザーとプロジェクトスキルルートにインデックスを付けます。これには、プロバイダーがサポートしている場合、.agents/skills や .claude/skills などの互換性ルートが含まれます。これには、Git リポジトリルートを検索するプロバイダーのプロジェクト祖先ルートも含まれます。構成された Pi、omp、Grok、Hermes ディレクトリが含まれます。有効なプロバイダープラグインは、選択したプロバイダーの `/` コマンドメニューにもスキルを提供します。`bb skill list` は、スキルルートを宣言する、有効化されインストールされているすべてのプロバイダーのネイティブスキルを示します。各スキルのプロバイダーフィールドには、そのファイルを読み取るすべてのプロバイダーの名前が付けられます。複数のファイル (たとえば ~/.agents/skills の下) が読み取られるファイルは、共有として 1 回リストされます。

ACP プロバイダープラグインのcustomAgents 設定で設定されたカスタムエージェントを含む、ACP エージェント (acp-*) は、acp-provider スキルに文書化されています。

アプリの data-dir config.json のトップレベルの CustomModels により、追加のピッカーエントリが追加されます。各エントリには、providerId (組み込みのプロバイダー ID または任意の acp-* プロバイダー ID)、モデル ID、およびオプションの displayName があります。bb は無効なエントリを警告とともにスキップします。その後、エントリは bb provider models 出力とモデルピッカーに表示されますが、プロバイダーは引き続き ID を受け入れる必要があります: claude-code とコーデックスはリストにない ID を受け入れますが、ACP エージェントはセッション開始時に不明な ID を拒否できます。OpenCode はリストにない ID を拒否するため、代わりに OpenCode モデルを OpenCode 設定に追加します。JSON を編集し、bb-app config の更新を実行します。CLI サーフェスの設定/解除はありません。streamerMode の一般設定では、これらのリストのすべてのエントリが非表示になります。カスタマイズの章を参照してください。

1 つのプロバイダー中立のスキルコレクションには、トップレベルのsharedSkillRootsを使用します。ユーザーパスとプロジェクトパスは同じ相対パス規則を使用します。bb は、これらのルートを読み取り専用ソースとしてインデックス付けします。次に、選択したスキルをすべてのプロバイダーに挿入します。bb ユーザーとプロジェクトのルートは、一致する共有ルートよりも高い優先順位を維持します。

`bb provider models` には、プロバイダーによって報告されたプライマリモデルと選択のみのモデルの両方がリストされます。--selected-model を使用して、プローブされていないモデルの推論の選択肢を見つけます。ACP はそのモデルのみをプローブし、結果をキャッシュします。各モデルは、reasoningDiscovery をレポートします。不明は、その選択肢がまだ発見されていないことを意味し、空のsupportedReasoningEffortsリストで既知の場合は、選択可能な推論レベルがないことを意味します。送信は発見を待つことはありません。キャッシュされたカタログにスレッドの推論レベルのないモデルがリストされている場合、BB は推論をプロバイダー要求から除外し、エージェントは独自の設定を保持します。
