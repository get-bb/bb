---
kind: instruction
title: bb Guide — Customization
summary: Command reference for the bb app theme, server-backed settings, keyboard shortcuts, sidebar preferences, host files, and voice transcription.
intent: Explain the CLI theme surface, server-backed app settings, and the remaining app-wide customization commands.
editingNotes: Keep flags accurate against the CLI implementation. Theme details live in the bb-cli skill's references/theming.md. Bundled plugins document their settings in the plugins chapter and their skills, not here.
---

カスタマイズコマンド

Keep Awake、同時実行制限、スレッドリスト、プッシュ通知などのバンドルされたプラグインは、それぞれの設定とコマンドを所有します。`bb guide plugins`を実行します。

テーマ — アプリ全体のパレットとタイポグラフィ

`bb theme` は、アプリパレットとタイポグラフィの一連の CSS 変数オーバーライドを制御し、サーバー側で永続化され、開いているすべてのウィンドウにライブで適用されます。ライト/ダークモードは、テーマレイヤーをその上に設定するクライアントごとの個別のモードです。カスタムテーマはディスク上にあり、テーマごとに 1 つのフォルダーが <bb-data-dir>/theme/<name>/theme.css にあります (パッケージ化されたアプリは ~/.bb/theme/… を使用します)。フォルダー名がテーマIDになります。

bb theme list 組み込みテーマとカスタムテーマ。アクティブなものを示します bb theme dir カスタムテーマのディレクトリを出力します (作成場所)
bb theme set <id> [--favicon-color <color>]
Activate a theme (built-ins: default, nord,
dracula, solarized, gruvbox, catppuccin),
preserving the favicon color unless the flag
supplies the complete selection
bb theme show [id] [--css] Print the active palette, or resolve <id> without
activating it; --css dumps the CSS
bb theme reset Back to the default theme; preserve favicon color
bb theme favicon set <color> Set favicon color; preserve the active theme
bb theme favicon reset Reset favicon color; preserve the active theme

カスタムテーマを作成するには、`bb theme dir` を実行し、<that-dir>/<name>/theme.css を記述してから、`bb theme set <name>` を記述します。名前は最大 64 文字で、文字または数字で始まり、その後に文字、数字、`.`、`_`、または `-` を使用します。組み込み ID は避けてください。オプションの `pierre-dark.json` / `pierre-light.json` (または `theme.json` `codeTheme` フィールド) には、一致するコードの色が付属しています。組み込みパレットは、一致する Shiki ペアを使用します。完全なデザイントークンのリファレンスは bb-cli スキル (references/theming.md) にあります。

テーマ CSS は、色だけでなくタイポグラフィもオーバーライドできます。`--font-terminal` は、`--font-mono` とは独立して統合端末のフォントファミリを制御します。これをテーマの `:root, .light` ブロックに設定し、一般的なフォールバックでスタックを終了します。

ファビコンの色は、`default`、`red`、`orange`、`yellow`、`green`、`teal`、`blue`、`purple`、`pink` です。テーマおよびファビコンのみのコマンドは、他の外観値を明示的に転送します。

「設定」→「外観」でパレットにマウスを移動すると、保存せずにそのウィンドウ内でパレットがプレビュー表示されます。`bb theme show <id>` は CLI に相当します。

機械可読出力を得るには、テーマコマンドに --json を追加します。

サーバーベースの設定

サーバー側に保存された設定はすべてのウィンドウに適用され、再起動後も存続します。

bb settings show
bb settings ai-services
bb settings ai-services set <thread-title|commit-message|voice> <automatic|off|service-id> [--plugin <plugin-id>]
bb settings ai-services test <thread-title|commit-message>
bb settings general <key> <value>
bb settings replay-onboarding
bb settings completed-turns [provider-id] [collapse|flat|default]
bb settings experiment <key> <value>
bb settings usage [--machine <id-or-name>] [--refresh]
bb settings cli-command [install|remove]
bb settings version [--force]
bb settings reload Reload bb-managed configuration

AI サービス: `bb settings ai-services` は、どの AI サービスがスレッドタイトル (およびブランチ名)、コミットメッセージ、および音声トランスクリプトを書き込むか、さらにプラグインが登録するすべてのサービスとその準備ができているかどうかを示します。`set` は、`automatic` (最初に bb クラウド、次にプラグイン ID とサービス ID による辞書順の他のすべての互換サービス (サードパーティのプラグインを含む))、`off`、または 1 つのサービス ID を選択します。選択されたサービスが別のサービスに交換されることはありません。サービスはプラグインとその ID によって識別されるため、2 つのプラグインが同じ ID を使用する可能性があります。その場合は `--plugin <plugin-id>` を渡します。`test` は、現在の選択に従ってサンプルタイトルまたはコミットメッセージを実行します。[設定] → [AI サービス] にも同じコントロールがあります。各プラグインは独自のモデルを選択します。削除された `BB_INFERENCE`、`BB_INFERENCE_FALLBACK`、および `BB_TRANSCRIPTION` 変数は、`~/.bb/config.json` で警告とともに無視され、`bb-app config set` はそれらを拒否します。

一般キー: `bb settings general` は、`bb settings show` 内の `generalSettings` からの任意のキーを受け入れます。未知のキーまたは不正な形式の値は、既知のキーのリストとともに拒否されます。ブール設定は `true`、`false`、`on`、または `off` を受け取り、`null` は設定を解除できる設定をクリアします。ほとんどは「設定」→「一般」に表示されます。マシン関連のキー (`machineServerUrl`、`serverAccessOrder`、`localNetworkEnabled`、`machineGitCredentialsEnabled`) は `bb guide machines` でカバーされます。ルートキーには `bb サーバー access` を優先します。

- `showDiagnosticEvents` (デフォルトは false) は、プロバイダー環境の解決と未処理のプロバイダーイベントをタイムラインに表示します。警告、エラー、モデルのフォールバックは、いずれの場合も表示されたままになります。
- `steerActiveThreadOnEnter` (新規インストールのデフォルトは true、保存された設定または作業を含む以前のインストールは false のままです): オンの場合、Enter キーは実行中のスレッドを制御し、Command+Enter キーを押してフォローアップをキューに入れます。オフの場合、それらは逆になります。Shift+Enter は改行を挿入します。
- コンポーザーの上の Git 変更、コンポーザーの上のコミットボタン (デフォルトではオフ)、およびプルリクエストは、プラグイン設定: `bb plugin config bb--git set showGitChanges false`、`bb plugin config bb--git set showCommitButton true`、および `bb plugin config bb--github-pr-status set showPullRequest false` です。
- `keepHistoryAfterContextClear` (デフォルトは false; 設定 → 一般 → コンテキストクリア前のメッセージを表示): true は、タイムライン、アウトライン、およびメッセージルックアップで `Context cleared` 境界より上にクリアされたスレッドの以前のメッセージを保持します。次のプロンプトでは引き続き新しいプロバイダーの会話が開始され、コンテキストメーターはリセットされます。
- `summarizeShellCommands` (デフォルトは true; 設定 → 一般 → シェルコマンドの要約): false は、ファイルの読み取り、一覧表示、または検索を行うシェルコマンドに `Searched for X` などの要約のタイトルを付けることを停止します。各コマンド行にはそのコマンドが表示され、コマンドとその出力に展開されます。
- `confirmThreadArchive` (デフォルトは true): 確認ポップアップを表示せずにアプリ内の親スレッドと子スレッドをアーカイブするには false を設定します。トーストでは引き続き「元に戻す」機能が提供されます。CLI および SDK アーカイブ呼び出しは常に非対話型です。
- `confirmDesktopQuit` (デフォルトは true; 設定 → 一般 → 終了前に確認する): バンドルされているサーバーにエージェントが動作している間、デスクトップアプリが終了する前に確認します。デスクトップはバンドルされたサーバーからのみそれを読み取るため、そこに設定します。スイッチは、そのサーバー上のデスクトップウィンドウにのみ表示されます。false (スイッチをオフ) は確認せずに終了します。ダイアログの「Don't ask again」も false を保存します。キャンセルするとウィンドウとランタイムが保持されます。ログアウト、シャットダウン、およびアップデーターの再起動ではダイアログがスキップされ、接続されたサーバーは実行を継続します。
- `terminalCopyOnSelect` (デフォルトは true; 設定 → 一般 → 端末 → 選択時にコピー) は、完了した端末の選択を正確にコピーし、「選択がコピーされました」と表示します。アプリ内の他の場所のテキストは変更されません。`bb settings general terminalCopyOnSelect <true|false|on|off>` または SDK `system.updateGeneralSettings` で設定します。オフの場合、明示的なコピー/貼り付けが機能します。サポートされている Linux ブラウザは、この設定とは関係なく、中クリックによる貼り付けにネイティブの主選択を使用し、フォールバックとして通常のクリップボードを使用することはありません。
- `streamerMode` (デフォルトは false) は、画面共有中にすべてのモデルリスト (ピッカー、`bb provider models`、および SDK) の `~/.bb/config.json` からすべての `customModels` エントリを非表示にします。エントリは構成ファイルに残ります。非表示のモデルに名前を付けるリクエストは引き続き実行され、デフォルトのモデル解決では完全なリストが表示されます。
- `allowFastServiceTier` (デフォルトは true; 設定 → プロバイダー): false は、サービス層コントロールを非表示にし、他の層 (高速、Codex 超高速) への明示的なリクエスト、保存されたプロジェクトのデフォルト、自動化、および変更前にキューに入れられたメッセージを含む、デフォルトのサービス層で新しいターンを実行します。オフの間に保存されたプロジェクトのデフォルトは、デフォルト階層を保持します。
- `managedBranchPrefix` (デフォルトは `bb/`、最大 64 文字) は、bb がワークツリーまたは新しいチェックアウトブランチに対して作成するすべてのブランチにプレフィックスを付けます。デフォルトでは `bb/fix-login-flow-thr_ab12cd34ef`、`sawyer/wt-` には `sawyer/wt-fix-login-flow-thr_ab12cd34ef` が与えられ、空の値にはプレフィックスが与えられません。bb は、有効な git ブランチ名を開始できないプレフィックスを拒否します。既存の支店はその名前を維持します。
- `providerOrder` (デフォルト `[]`) はプロバイダー ID の JSON 配列であり、`defaultProviderId` (デフォルト `null`) はデフォルトのプロバイダーの名前です。`null`でクリアです。
- `idleProviderSessionTimeoutMinutes` (デフォルトは `30`; 設定 → プロバイダー → 構成 → アイドル状態のエージェントセッションの解放) は、エージェントが最後のターンからアイドル状態になれる時間を設定します。その後、すべてのマシンがプロバイダープロセスを停止します。許可される値は、`0` (ASAP)、`5`、`10`、`30`、および `60` です (例: `bb settings general idleProviderSessionTimeoutMinutes 5`)。マシンは 5 分ごとにチェックを行うため、リリースにはタイムアウトを超えて最大 5 分かかる場合があります。変更はライブおよび再接続時に適用されます。アクティブな作業または保留中の作業がない、復元可能なセッションのみが対象となります。スレッドは履歴を保持し、次のメッセージで再開します。`bb thread stop` は依然としてランタイムを手動でリリースします。これは、ロードされるプロセスやメモリの制限ではありません。`bb settings show` で値を読み取ります。SDK 呼び出し元は `system.config()` および `system.updateGeneralSettings({ ...config.generalSettings, idleProviderSessionTimeoutMinutes: 5 })` を使用します。
- `telemetryEnabled`: 以下のテレメトリを参照してください。

`bb settings replay-onboarding` は `onboardingCompletedAt` をクリアするため、最初の実行セットアップガイド (エージェントの接続、プロジェクトの追加、プラグインの選択、デバイスのセットアップ) が開いているすべてのクライアントに再び表示されます。設定→一般→セットアップガイドにも同じボタンがあります。

`bb settings usage --refresh` は、新しいプロバイダーの使用状況を取得します。通常の読み取りでは、結果が 10 秒間再利用される場合があります。SDK に相当するものは `bb.sdk.system.usageLimits({ refresh: true })` です。1 台のマシンにサインインしているプロバイダーアカウントのみを報告します。アカウントプーラーアカウントとプロバイダー使用状況パネルについては、`provider-usage` スキルを参照してください。

コマンドライン: [設定] → [一般] → [コマンドライン] では、bb サーバーを実行するコンピュータ上の PATH に `bb` コマンドを配置します。これにより、bb の外部で実行されているユーザー、スクリプト、またはエージェント (Claude Code や Codex など) が bb を制御できるようになります。bb のスレッドにはすでに `bb` があります。`bb settings cli-command` は状態を示し、`install` または `remove` は状態を変更します。[インストール] では、`~/.bb/bin/bb` のランチャーが `~/.local/bin` などの PATH フォルダーにリンクされます (Windows では、`~/.bb/bin` がユーザー PATH に追加されます)。 bb は別の `bb` を置き換えることはありません。新しい端末で最初に `bb` が実行されている間、インストールは拒否されます。例外は `~/.local/bin/bb` および bb machine インストールが追加された場合で、このインストールはランチャーに置き換えられます。インストールされている bb (`npx bb-app` またはデスクトップアプリ) のみがこれを提供します。ソースチェックアウトではそうではありません。

完了したターン: `bb settings completed-turns` は、各プロバイダーが完了したターンを表示する方法をリストします。`collapse` は、ターンの作業を 1 つの「作業対象」行に折りたたんで、最終的な回答を表示したままにし、`flat` は、すべてのステップを表示したままにします。各プロバイダーにはデフォルトがあります (クロードコードは `flat`、他のファーストパーティプロバイダーは `collapse`)。 `--json` は、各値が設定に由来するか、デフォルトに由来するかを示します。`bb settings completed-turns <provider-id> <collapse|flat>` はそのプロバイダーに対してこれをオーバーライドし、`default` はオーバーライドを削除します。`bb thread log` を含む既存のスレッドにも適用されます。「設定」→「プロバイダー」には、プロバイダーごとに同じスイッチがあります。

アプリリンク: Linear や Reflect などのアプリへの明示的な Markdown リンクは、そのスキームが以前に許可されていない限り、確認付きで表示デバイス上で開きます。[そのデバイスに承認を保存することを常に許可する] を選択します。「設定」→「一般」→「リンク」→「アプリリンク」で承認を取り消すことができます。すべてのクライアントは、現在の BB サイトとデバイスプロファイルの承認をローカルに保存します。デバイスやサーバーのアドレス間で同期することはありません。プラグイン SDK は、表示しているクライアントの承認をリストしたり、取り消したりすることができます。リモートクライアントの localStorage を読み取りまたは変更する CLI コマンドはありません。

スレッドを読み取ると、いずれかのクライアントでスレッドが読み取られると、スレッドのプッシュ、Web、およびデスクトップ通知が削除され、表示されているフォーカスされた bb ウィンドウまたはタブで開いているスレッドには Web またはデスクトップのシステム通知が表示されません。

実行中のスレッドの変更、プルリクエスト、および親スレッドと子スレッドは、ペインの右上にあるカード内にあり、ヘッダーから開かれるか固定されます。電話は作曲家よりも上にあります。

bb は、エージェントプロセスとセットアップおよび破棄スクリプトを低い CPU 優先度 (および macOS では、bb サーバーとアプリケーションスケジューリングを備えたデーモン) で実行するため、エージェントの負荷が高くても応答性を維持します。端末は通常の優先順位を維持します。

マシンは 30 秒未満のネットワーク切断を通じて接続を維持します。そのデーモンは同じサーバーセッションを再開するため、端末と実行中のリクエストは新しいセッションを開くことなく続行されます。

スレッド行メタデータは、組み込みスレッドリストに「整理」→「行」→「メタデータ」を追加します。各スレッドタイトルの下に、プラグインがプルリクエスト番号などの詳細を表示する行が追加されます。

アイドル時に更新すると、[設定] → [更新] (`bb updates app auto on|off`) に「BB を自動的に再起動して更新する」スイッチが追加されます。これにより、BB は 1 時間ごとに更新をチェックし、スレッドが実行されなくなったら新しいバージョンに再起動し、`bb updates app apply --when-idle` を有効にします。`bb guide machines`を参照してください。

実験: `bb settings experiment <key> <true|false>` は、デフォルトのオフの実験を切り替えます ([設定] → [実験])。機能をゲートする実験は、以下のサーバーパフォーマンス診断の `bb guide machines` の `serverMove`、`performanceDiagnostics` に文書化されています。`compactExpiredCache` は、アイドル状態のスレッドのプロンプトキャッシュの期限が切れ、そのコンテキストが少なくとも 100k トークンを保持している場合に、コンポーザーで Compact チップを提供します。`--compact-first` については `bb guide thread-messaging` を参照してください。`serverRoutes` を使用すると、マシンは利用可能なすべてのサーバーアクセスルートを学習し、最初に応答したルートを介して接続できます。`bb guide machines` のサーバーアクセスを参照してください。早期採用者向けにデフォルトでオンになっています。`pluginUpdates` は、「設定」→「更新」および「すべて更新」でプラグインの更新をリストし、サイドバーの更新バッジにカウントします。`bb guide plugins`を参照してください。`bb settings general earlyAdopter on` (設定 → 実験 → アーリーアダプターになる) は、アーリーアダプターとしてマークされた実験 (現在は `compactExpiredCache`、`pluginUpdates`、および `serverRoutes`) をオンにします。自分で設定した実験はあなたの価値を維持します。

ランチャーの設定

`bb-app config` および `bb-app env` は、実行中のサーバーのランタイム設定をリロードしますが、CLI は、バインディング/ポート、データおよび開発アプリのポート、テレメトリ、継承されたスキルルート、`BB_LOG_LEVEL` などの起動のみの設定を識別します。`BB_APP_URL` をライブで変更するには、`bb-app env` ではなく `bb-app config` を使用してください。起動のみの変更後、`bb-app stop && bb-app start` を実行するか、デスクトップアプリを再起動します。それまでは、`BB_SERVER_BIND_HOST` を変更または設定解除しても、以前の `0.0.0.0` リスナーは閉じられません。

`--server-bind-host 0.0.0.0` (または `BB_SERVER_BIND_HOST=0.0.0.0`) は、直接リモートアクセスのためにすべてのインターフェイスをリッスンします。コンテナもポートを公開する必要があります。再起動せずに信頼できる LAN から bb に到達するには、`bb サーバー access add local-network` (`bb guide machines`) を優先します。BB は、`localhost`、IP アドレス (LAN および Tailscale IP を含む)、利用可能なサーバーアクセスルートのホスト名 (Tailscale プラグインのサーブアドレスなど)、または `BB_APP_URL` のホスト名であるリクエストホストを受け入れます。カスタム DNS 名またはリバースプロキシの場合は、CLI または SDK からなど、接続する前に `npx bb-app config set BB_APP_URL https://bb.example.com` を実行します。転送されたホストヘッダーは、未構成の名前を承認できません。BB Connect には追加の構成は必要ありません。

キーボードショートカット

[設定] → [キーボード] は、コマンドごとのショートカットオーバーライドを記録し、サーバー側で永続化され、デスクトップメニューアクセラレータを含む接続されているすべてのウィンドウにライブで適用されます。リセットはオーバーライドを削除し、bb の現在のデフォルトに戻ります。`disabled` はコマンドのバインドを明示的に解除します。`Mod` は、macOS ではコマンドを、Windows/Linux ではコントロールを意味します。完全なデフォルトテーブルは docs/configuration.md にあります。

bb settings keyboard list
bb settings keyboard hints <true|false>
bb settings keyboard set <command> <shortcut|disabled> [--platform mac|windows|linux]
bb settings keyboard reset [command] [--platform mac|windows|linux]

`keyboard list` は、コアコマンド ID とその有効なバインディング、および保存されたすべてのオーバーライドを出力します。例には、`panel.previousTab` / `panel.nextTab`、`pane.focus.left|right|up|down`、`pane.maximize.toggle`、および最初はバインドされていない `panel.fullScreen.toggle` が含まれます。フォーカスされたターミナルは、シェルが読み取るキー、つまり Ctrl、Alt、または Cmd を持たないキー (Escape、Enter、矢印、入力)、および単純な Ctrl+文字、Ctrl+Space、Ctrl+[、Ctrl+]、Ctrl+\、および Ctrl+/ を保持します。ファンクションキーを含む他のバインドされたショートカットはすべて、ターミナルからコマンドを実行します。そのため、`terminal.find` は macOS では `Cmd+F` になり、その他の場所では `Ctrl+Shift+F` になります。`hints` (デフォルトは true) は、修飾キーを押している間に表示される遅延ショートカットバッジを表示または非表示にします。ショートカットはどちらの方法でも機能します。

`history.back` / `history.forward` (`Mod+[` / `Mod+]`) は、サイドバーの矢印のように、現在のウィンドウで開かれているページをたどります。`thread.previous` / `thread.next` は代わりにサイドバーの順序に従います: デスクトップでは `Mod+Shift+[` / `Mod+Shift+]`、Web では `Control+Shift+[` / `Control+Shift+]`。スレッドがロード中であっても、押すたびに、ショートカットが開いた最後のスレッドから進みます。

`thread.rename`、`thread.archive`、`thread.markRead`、および `thread.pin` はバインドされていない状態で開始され、フォーカスされたペインの開いているスレッドで動作します。一致するスレッドメニュー項目のように、[既読] と [ピン留め] を切り替えます。

`settings.search` (`/`) は、[設定] 検索フィールドに焦点を当てます。これは設定ページ、外部フィールド、エディター、およびメニューでのみ機能するため、別のベアキーにバインドできます。異なるページ上のページコマンドが競合することはありません。

オープン質問カードは、`question.select.1` ～ `9` (`1` ～ `9`)、`question.submit` (`Mod+Enter`: 次へ、または最後の質問で送信)、`question.previous` / `question.next` (カードにフォーカスがある `ArrowLeft` / `ArrowRight`)、および `question.cancel` をバインドします。(`Mod+.`)。カードの外側のテキストフィールドをスキップします。カードの回答フィールドで、`Enter` は次の質問に進むか送信し、`Shift+Enter` が行を追加します。

オーバーライドは `--platform` でスコープ指定できます。これがなければ、すべてのプラットフォームに適用されます。プラットフォーム固有のオーバーライドは、無効な場合も含めて、一般的なオーバーライドよりも優先されます。スコープ付き `set` および `reset` は、他のプラットフォームのオーバーライドを保持します。unscoped `set` は一般的なオーバーライドを更新し、unscoped `reset` はコマンドのすべてのスコープ (省略された場合はすべてのコマンド) をクリアします。SDK はバインディングの書き込みに `system.updateKeyboardSettings` を使用し、バインディングの読み取りに `system.config` を使用します。

プラグインコマンドは、バインド ID として `plugin:<plugin-id>/<command-id>` を使用します (例: `bb settings keyboard set plugin:example/open-issue Mod+Shift+I`)。 `reset` はプラグインのデフォルトを復元します。プラグインの無効化、再有効化、およびリロード後もオーバーライドされます。デフォルトのないコマンドはバインドされていない状態で開始され、競合するプラグインのデフォルトはバインドされていないままになります。プラグインのデフォルトは、`keyboard list` ではなく、各アプリウィンドウで解決されるため、CLI/SDK 呼び出し元は、同じ更新で競合する明示的なバインディングをクリアする必要があります。

サイドバーの設定

`bb settings ui` は、すべてのウィンドウ、デバイス、および CLI で共有されるサーバー側のサイドバー設定を読み書きします。同じレジストリには、どのスレッド情報パネルセクションが折りたたまれているか (`infoPanel.collapsedSections`)、スレッドペインのスレッドコンテキストカードが開いたまま固定されているかどうか (`threadContextCard.pinned`)、どのセクションが折りたたまれているか (`threadContextCard.collapsedSections`)、サイドバーの更新ボタンにプロバイダー CLI の更新が含まれているかどうか (`sidebar.updates.providerCli`)、カードのスキップボタンの非表示を更新するもの (`sidebar.updates.skipped`) が格納されます。ボタンは、リスト外の更新が到着するまで非表示のままです。`bb settings ui reset sidebar.updates.skipped` が再び表示します。

bb settings ui list [--json]
bb settings ui get <key> [--json]
bb settings ui set <key> <value> [--json]
bb settings ui reset <key> [--json]

`list` は、すべてのキーをその値、リビジョン、および簡単な説明とともに出力します。`set` は列挙キーとプロバイダーキーのプレーン文字列を受け取り、リスト、マップ、および `null` の場合は JSON を受け取ります。別の作成者がキーを変更した場合は 1 回再試行されます。`reset` はデフォルトを書き込みます。SDK は、`sdk.system.uiPreferences.list()`、`.set()`、および `.reset()` を提供します。

スレッドリストは `sidebar.threadListProvider` によって描画されます。デフォルトは `__automatic__` です。バンドルされたスレッドリストプラグイン (`thread-list/thread-list`) 以外で最初にインストールされたスレッドリストプラグイン、またはバンドルされたプラグインがない場合はバンドルプラグインなので、スレッドリストプラグインをインストールするとそれに切り替わります。`bb settings ui set sidebar.threadListProvider <plugin-id>/<slot-id>` でいずれかを選択するか、リセットして自動に戻します。プラグインが無効またはアンインストールされている選択されたリストは、返されるまで自動として動作します。バンドルされているスレッドリストプラグインは、独自のレイアウト (編成モード、並べ替え、グループ化、非表示グループと折りたたまれたグループ) を保持し、ここからレガシー `sidebar.*` レイアウトキーを 1 回だけコピーします。`bb thread-list prefs` でレイアウトを変更します (`bb guide plugins` を参照)。

コンポーザーの入力ボックスは `composer.provider` によって描画されます。デフォルトは `__automatic__` です。インストールした最初のコンポーザープラグイン、または何もない場合はバンドルされた Composer プラグイン (`bb--composer/composer`) です。`bb settings ui set composer.provider <plugin-id>/<slot-id>` のいずれかを選択するか、リセットして自動に戻します。プラグインが無効またはアンインストールされている選択したコンポーザーは、復帰するまで自動として動作します。コンポーザープラグインが有効になっていない場合、コンポーザーは表示されません。

1 つのプラグインのみが描画できるすべてのサーフェスは同じルールに従います。bb 独自のプラグインが含まれます。プラグインが有効になっている間はあなたの選択が勝ちます。それ以外の場合、Automatic は最初にインストールしたプラグイン (プラグイン ID による)、次に bb 独自のプラグイン (バンドルまたは bb の公式マーケットプレイスから)、次に bb の組み込みビューを使用します。スレッドリスト、ナビゲーション、コンポーザキーに加えて、選択できるのは `diff.provider`、`sourceCode.provider`、`threadHeader.titleProvider` (それぞれ bb 独自の `__builtin__` も必要です)、JSON マップ `fileOpener.byExtension`、`codeFence.byLanguage`、`messageDirective.byName` です。ここで、キーが欠落している場合は自動を意味します。複数のプラグインを主張するメッセージディレクティブには、自動的に勝者はありません。そこでプラグインピッカーを選択するか、たとえば `bb settings ui set messageDirective.byName '{"task":"tasks/task"}'` を使用するまで、メッセージ内にプラグインピッカーが表示されます。それぞれの選択は変更内容に応じて異なります。コンポーザー、スレッドリスト、ナビゲーション、レンダラー、ヘッダータイトルの場合は [設定] → [外観]、コードブロックとディレクティブの場合は [外観] → [マークダウン]、および [設定] → [ファイル] → [ファイルオープナー] です。

宛先の垂直レールは、どの画面サイズでもサイドバーの左端に表示されます。ホームが一番上にあり、最後のスレッドに戻ります。表示される宛先 (プラグイン、スキル、プラグインパネル) が続きます。[詳細] には、隠された目的地とナビゲーションのカスタマイズが含まれます。設定は一番下にあります。新しいスレッドはサイドバーのヘッダーに配置され、レールから隠すことはできません。レールの横にあるリストは、スレッドリスト、プラグイン、スキル、設定の間で切り替わり、サイドバーを折りたたむとそのリストが非表示になり、レールから離れます。レールの順序と可視性は `sidebar.pluginPanelOrder` と `sidebar.visiblePluginPanels` です。macOS デスクトップアプリでは、ワイドウィンドウに、ウィンドウコントロール、戻ると進む、およびサイドバーの切り替えを保持するタイトルバーが追加されます。サイドバーとページはその下のカード内にあります。狭いウィンドウや電話では、レールは引き出しの中にあります。ホーム、プラグイン、スキル、設定はその横のリストを入れ替えて引き出しを開いたままにし、プラグインページが引き出しを閉じます。

以下のレールとトップリストは、バンドルされたナビゲーションプラグインの 2 つのレイアウトであり、スレッドリストのようにフォークできる組み込みです。`sidebar.navigationProvider` はナビゲーションを描画するものを選択します: `navigation/rail` (上のレール)、`navigation/top-list` (スレッドリストの上のラベル付き行)、別のナビゲーションプラグイン `<plugin-id>/<slot-id>`、または `__automatic__` (デフォルト: 別のプラグインからの最初のナビゲーション、それ以外の場合は `navigation/rail`)。 [設定] → [外観] → [ナビゲーション] でいずれかを選択するか、次のいずれかを選択します。

bb settings ui set sidebar.navigationProvider navigation/top-list
bb settings ui reset sidebar.navigationProvider

一番上のリストには、表示される宛先、その中の新しいスレッド、およびスレッドリストの上に「その他」が配置され、設定がフッターに移動され、設定、プラグイン、およびスキルのリストに「アプリに戻る」行が追加されます。新しいスレッドは、他の行と同様に並べ替えたり、非表示にしたりできます。折りたたむとサイドバー全体が非表示になり、macOS デスクトップアプリでは別のタイトルバーが表示されます。ナビゲーションプラグインは、レールを描画するかリストを描画するかを宣言し、一致するレイアウトを取得します。リストナビゲーションでは、サイドバーの切り替えの横に独自のコントロールを配置することもできます。同じ順序および可視性キーがすべてのプロバイダーに適用されます。

フッターアクション: `sidebar.footerOrder` および `sidebar.hiddenFooterItems` は、`builtin:settings` (トップリストのみ)、`builtin:mobile`、`builtin:report-bug`、または `plugin:<encoded pluginId>/<encoded registrationId>` の文字列リストです。これらはプラグインのリロードや一時的に利用できないプラグインの後も存続します。新しいアイテムはデフォルトで表示されます。

bb settings ui set sidebar.hiddenFooterItems '["plugin:bb--provider-usage/usage"]'
bb settings ui reset sidebar.hiddenFooterItems

アプリでは、サイドバーフッターの [その他] メニューに、非表示のアクションと適合しないアクションが含まれています。[設定] → [外観] → [サイドバーフッター] を選択するか、アクションを右クリックしてフッターを編集します。

コマンドパレットのスレッド検索には、ブラウザーローカルの独自のアクティブ/アーカイブフィルターがあります。これはサーバー設定や CLI/SDK オプションではありません。サイドバーのスレッドリストのアクティブ/アーカイブフィルターは、スレッドリストプラグインの `threadLifecycles` 設定です。

サイドバーの幅と開いた状態はウィンドウごとに決まり、ブラウザーに対してローカルに維持されます。

ホストファイルと音声トランスクリプション

bb file read|書き込み|リスト|パス|mkdir|移動|削除 ...
bb voice transcribe <audio-file> [--type <mime>] [--prompt <context>]
--type defaults to audio/webm

`bb file` は、リモートマシンに対して `--host` をサポートし、アクセスを絶対ディレクトリの下に制限する変更コマンドに対して `--root` をサポートします。`bb file write` は `--content` または `--stdin` のいずれかを受け取ります。`bb file paths` は、`--files` または `--directories` で絞り込まれない限り、ファイルとディレクトリをリストします。`bb file list` および `bb file paths` には、ドットで始まるエントリが含まれます。それらをスキップするには、`--no-hidden` を渡します。どちらもデフォルトの依存関係セットをスキップし、`node_modules`、`.venv`、`.pnpm-store`、ルート相対 `.claude/worktrees` などのディレクトリをキャッシュします。`--exclude <names...>` はそのセットを置き換えます。エントリは、`/` 区切り文字を使用して、任意の深さのベース名または正確なルート相対パスと一致します。メタデータと機械可読な結果には `--json` を使用します。

`bb file remove` には端子なしの `--yes` が必要です。`bb file remove --recursive` および `sdk.files.remove({ recursive: true, ... })` は、まず、ネストされたチェックアウト内の開発サーバーを含む、作業ディレクトリがディレクトリ内にあるプロセスを停止します (macOS および Linux のみ)。

音声文字起こしは、`bb settings ai-services set voice <automatic|off|service-id>` で選択した音声入力サービスを使用します。bb は最大 25 MB の録音を受け入れますが、サービスごとに下限が設定される場合があります。Codex は最大 20 MB を必要とします。これらの制限は、アプリ SDK および CLI に適用されます。アプリのマイクの選択はブラウザーごとに行われ、`bb` コマンドはありません。コンポーザーのマイクを右クリックし、Shift+F10 を押すか、「設定」→「音声入力」でマイクコントロールをクリックして、デスクトップポップオーバーまたはモバイルドロワーで環境設定を開きます。開くとローカル波形プレビューが開始されます。閉じると解放されます。録音コントロールにはキャンセル、停止、送信が含まれます。アイドル状態でも設定を利用できます。

入力が欠落しているか読み取れない場合は、システムのデフォルトにフォールバックし、その後、他の使用可能な入力にフォールバックします。アクセス許可の拒否はフォールバックをトリガーしません。切断すると、同じレコーダーの入力が切り替わり、キャプチャされたオーディオが維持されます。再接続された優先デバイスは、次の録画で使用されます。設定が欠落しているだけでは警告は表示されません。キャプチャの失敗はアイドル状態のマイクで警告されます。入力を切り替えたりキャプチャを停止したりすることなく、プレビューまたは録音行で 5 秒間のほぼ無音の音声警告が表示されます。プレビュー音声は保存されたり、書き起こされたりすることはありません。

テレメトリー

匿名使用状況テレメトリは、[設定] → [一般] → [プライバシーと診断]、`bb settings general telemetryEnabled false`、または SDK `system.updateGeneralSettings` と `telemetryEnabled` によって制御されます。保存された設定はすぐに有効になります。`BB_TELEMETRY=false` は、保存された設定が有効になっている場合でも、常にテレメトリを無効にします。

モバイルアプリのダウンロード

「設定」→「モバイル」では、パブリック `get-bb/bb` GitHub `android-testing` リリース (`bb-android.apk`) から iOS TestFlight (https://testflight.apple.com/join/T9MayTMb) と Android APK をリンクし、「モバイルデバイスの追加」を通じてどちらかのアプリをペアリングします。`bb settings mobile-app --json` または SDK `system.mobileAppDownloads()` は両方のリンクを返します。Android のバージョン、ビルド、サイズ、アップロード日を確認するには、`--details --json` を追加するか、`system.mobileAppReleases()` を呼び出します。メタデータが利用できない場合、`android` は `null` となり、リンクは引き続き機能します。Android アプリ内で、このページでは、インストールされているネイティブビルド番号と公開されている APK を比較します。ビルドレポートのない古いアプリは更新ステータスを判断できません。インストールされたバージョンとビルドはデバイスローカルです。CLI および SDK メタデータは、公開された APK を報告します。

サーバーのパフォーマンス診断

`bb-app --perf-diagnostics` または `BB_PERF_DIAGNOSTICS=1` (変更するには再起動) から始めて、`bb settings experiment performanceDiagnostics true|false` を実行します。コレクションには両方が必要です。オーバーヘッドが追加され、ローカルパスを含む CPU プロファイルが 30 秒ごとに `$BB_DATA_DIR/logs/performance/` に書き込まれます (12 時間保持)。また、プランが大きなテーブルを調べたり、弱いインデックスを選択したりするクエリについては、`Slow SQLite query plan` 警告をサーバーログに記録します。Chrome DevTools で `.cpuprofile` を開きます。

デスクトップ設定 → サーバー → **この Mac を表示** (または macOS の場合は **このコンピュータを表示**) はデフォルトでオンになっており、この Mac/コンピュータが選択されている間は無効になります。チェックを外すと、別のサーバーがアクティブで代替サーバーが存在する間、組み込みサーバーがサーバーの選択肢から非表示になります。アクティブな場合、またはそれが唯一の選択肢である場合、リストに表示されたままになります。この設定は、ローカルランタイムを停止したり、アクティブサーバーを変更したりすることはありません。

デスクトップは `showBuiltinServer: false` を `<userData>/server-target.json` に保存します。missing は表示されていることを意味し、デフォルトを保存するとフィールドが省略されます。他のトップレベルのメタデータは保持されます。これはデスクトップローカルの設定であり、サーバー設定 CLI/SDK エンドポイントはありません。寛容なリーダーを使用したビルドはフィールドを無視し、保存時にフィールドを削除する可能性があります。古い厳密なリーダーはファイル全体を拒否する可能性があるため、寛容リーダー修正 #5286 より前のビルドにロールバックする前にバックアップを保存してください。

アウトバウンドネットワーキング

bb 自身のサーバー、デーモン、およびワーカープロセスは OS 管理の認証局を信頼し、デフォルトでノードの環境プロキシサポートを有効にします。端末、プロバイダー CLI、およびエージェントシェルは、ユーザーのノードネットワークのデフォルトを維持します。`HTTP_PROXY`、`HTTPS_PROXY`、および `NO_PROXY` を `bb-app env set` または起動環境で構成します。`NO_PROXY` には `localhost,127.0.0.1,::1` を含めます。`NODE_EXTRA_CA_CERTS` は PEM バンドルを追加します。`NODE_USE_SYSTEM_CA=0` と `NODE_USE_ENV_PROXY=0` はデフォルトをオプトアウトします。変更後、bbを再起動します。プロキシのサポートには、ノード 22.21 以降、24.5 以降、または 26 が必要です。デーモン WebSocket はこれに従いますが、他のカスタムソケット/エージェントライブラリは依然としてこれをバイパスできます。

再起動後に中断されたスレッドを再開することは、[設定] → [一般] で利用できます (デフォルトはオフ)。 `bb settings general resumeThreadsAfterRestart true` または `false` で切り替えるか、SDK の `system.updateGeneralSettings` で切り替えます。既存の実験のオプトインは保持されます。
