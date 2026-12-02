# 組み込みのブラウザ自動化

`bb browser` は、BB デスクトップタブを制御する自動統合のための実験的なコア API です。バンドルされているブラウザオートメーションプラグインは、独自の `bb browser-automation` セッションコマンドを追加します (ブラウザオートメーションスキルを参照)。別のプラグインは同じコア接続を独立して使用できます。

`bb browser instances --host <host-id> --json` から始めます。すべてのタブ/コントロール操作に `--host <host-id> --instance <instance-id> --generation <generation> --thread <thread-id>` を指定します。ブラウザホストはエージェントホストと異なっていてもかまいません。アクティブなデスクトップウィンドウを推測しないでください。

- `tabs`: ネイティブタブとそのコントロール状態をリストします。
- `create [--url <http(s)-url>] [--reveal]`: ユーザーのサインイン Cookie を使用して、BB ブラウザープロファイルにタブを作成します。デフォルト: 非表示、約:空白。
- `acquire <tab-ids...> --controller <label> [--ttl-ms <ms>]`: 排他的タブコントロールを取得します。最初のタブは、所有スレッドがすでにフォーカスされている場合にのみ表示されます。スレッドを切り替えたり、デスクトップウィンドウをアクティブにしたりすることはありません。デフォルトの有効期限は 5 分、最大 30 分です。制御されたタブには、BB ブラウザプロファイルのサインイン権限が与えられます。
- `connection <lease-id> --output <new-file>`: CLI ホスト上でモード 0600 のプライベート接続 JSON を書き込みます。ループバック WebSocket エンドポイントは、ブラウザーホストでのみ使用できます。それを統合ワーカーに非公開で渡します。共有ポートやチャット出力を通じて公開しないでください。
- `release <lease-id>`: タブを開いたままにしてオートメーションを取り消します。
- `reveal <tab-id>`: スレッドがすでにフォーカスされている場合にのみ、サイドパネルを開いて既存のネイティブタブを選択します。それ以外の場合は、現在のビューを変更しないままにしておきます。
- `capture <tab-id> --output <new-file>`: タブをフォーカスせずに、制限された JPEG を CLI ホストに保存します。
- `close <tab-id>`: ネイティブタブを明示的に閉じます。
- `watch`: 中断されるまで、変更されたタブのスナップショットを 2 秒ごとに出力します。レポートエラーを切断します。これはロスレスイベントログではありません。

Cookie インポートは、デスクトップホストにインストールされているブラウザからサインインセッションを BB ブラウザプロファイルにコピーします。これら 2 つのコマンドは、`--host`、`--instance`、および `--generation` を受け取りますが、`--thread` は受け取りません。

- `import-sources`: 既知のブラウザーエントリ (Chrome、Chromium、Helium (macOS)、Edge、Brave、Vivaldi、Opera、Arc (macOS)、Dia (macOS)、Firefox、Zen、Safari (macOS)) と、自動的に検出された Chromium/Firefox Cookie ストア、そのプロファイルと Cookie 数、およびそれらが利用できない理由 (`notInstalled`、`browserRunning`、`needsFullDiskAccess`、 `needsKeychainApproval`、`unsupportedPlatform`）。
- `import-cookies --from <source-id> --profile <directory>`: そのプロファイルの Cookie ストアを読み取り、BB ブラウザプロファイルに書き込みます。最初にソースブラウザを終了する必要があります。macOS は、Chromium ブラウザの場合はキーチェーンアクセスを要求し、Safari の場合はフルディスクアクセスが必要です。結果には、インポートされた数とスキップされた数に加えて、スキップされたホストが報告されます。`ok: false`には理由があります。1 回限りのコピーであり、同期は行われません。パーティション化された Cookie とデフォルト以外の Firefox コンテナはスキップされます。デスクトップのみ (macOS および Linux)。 `import-sources` によって返された正確なソース ID を使用します。追加のストアには安定した不透明な `storage-…` ID があります。

Discovery は、既知のブラウザーに加えて、Flatpak や Snap などの標準的なユーザーごとの場所にある他の Chromium および Firefox Cookie ストアを検出します。暗号化シークレットは読み取られず、BB 自身のデスクトッププロファイルは除外されます。任意のカスタムの場所、他の Cookie 形式、およびカスタム暗号化はサポートされていません。再スキャンを更新します。

すべてのコマンドは JSON 出力をサポートします。プラグインコードでは `bb.sdk.experimental_desktopBrowsers` を使用します。プラグインガイドには、タイプされたサーフェスが記載されています。停止/テイクオーバーはネイティブ制御を取り消します。所有スレッドを停止すると、そのサーバー制御リースも解放されます。古い接続世代では、置換ウィンドウを制御できません。

クラウドブラウザはサポートされていません。登録されたホスト上のヘッドレス Chrome は、ブラウザオートメーションプラグインに属します。
