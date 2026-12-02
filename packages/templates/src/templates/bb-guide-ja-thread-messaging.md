---
kind: instruction
title: bb Guide — Thread messaging
summary: Command reference for thread messages, ownership, interactions, and queued messages.
intent: Document how agents talk to threads and manage their queues.
editingNotes: Keep flags accurate against the CLI implementation. Run the json-flag-enforcement and command-output tests after changes.
---
スレッドメッセージング

メッセージングコマンドには、明示的なスレッド ID または --self が必要です。

メッセージング:

  bb thread tell <id> <message>            フォローアップメッセージを送信する
  bb thread tell <id> --message-file <path>
                                           Read the message from a file; `-` reads stdin. Use this for
                                           multi-line or Markdown messages: inside double quotes the
                                           shell runs `backticks` and $(...) before bb sees them
    --mode <mode>                          メッセージモード: ステア (デフォルト)、キュー、または自動
    --model <model>                        このターンのモデルオーバーライド
    --reasoning-level <level>              推論レベルのオーバーライド
    --plan                                 プロバイダーの /plan アクションとしてメッセージを送信します。
    --send-at <when>                       ISO 8601 タイムスタンプまたは今からの期間 (30 秒、10 分、2 時間、7 日) でディスパッチします。
    --compact-first                        アイドル状態のスレッドのコンテキストを圧縮し、圧縮が完了したら送信します
    --file <path>                          CLI - ローカルの絶対パス、ファイル: URL、またはアップロードされたファイルのパス
    --image <path>                         CLI - ローカルの絶対パス、ファイル: URL、またはアップロードされた画像のパス

  デフォルトで操縦者に伝え、メッセージをアクティブなターンに即座に配信します。エージェントが空くまで待機できる緊急でないフォローアップには、--mode キューを使用します。--mode はライブターンを自動で制御し、アイドル状態のスレッドで新しいターンを開始します。ターンの開始中に送信された入力は、`waitingOn: turn-starting` のキューに残ります。`turn/started` はそれを目覚めさせ、そのターンに誘導します。ユーザーの対話 (未解決の質問または承認) を待っているターゲットはプロンプトを受け取ることができません。その後、tell はメッセージをスレッドのキューに追加し、対話が安定するとメッセージをディスパッチします。その結果は失敗ではないため、再送信しないでください。`--json` は、`delivery` を `sent` または `queued` として報告します。送信された応答には、配信されたメッセージのスレッドイベントシーケンスである `messageSequence` (`maxSeq` が到達するタイムラインにはすでにメッセージが表示されています)、または何も記録されていない場合は null (`/clear` など) が含まれます。キューに入れられた回答には、`id`、`waitingOn`、`sendAt` を含む完全な行が `queuedMessage` として含まれます。遅延メッセージは、遅延中に失敗したスレッドを待機し、スレッドが再試行されたときに配信されます。

  --plan は、コンポーザーのプランアクションが送信するのと同じ構造化された /plan コマンドを送信するため、エージェントは実行前に承認のためのプランを提案します (クロードコードおよびコーデックススレッド)。宣言されたプランアクションのないプロバイダーは、spawn と Tell の両方でエラーが発生し、--plan を拒否します。プレーンな「/plan ...」テキストは認識されません。リテラルテキストとしてプロバイダーに届きます。`bb thread interactions` で提案された計画を承認または拒否します。`bb thread cancel-plan` は計画モードを早期に終了します。SDK 呼び出し元は、`@bb/sdk` から `createBuiltinPlanCommandTextInput(text)` を使用して同じ入力を構築し、それを `input` として `threads.spawn` または `threads.send` に渡します。

所有：

  bb thread update [id]                    スレッドのメタデータを更新する
    --self                                 ターゲットの現在のスレッド
    --title <title>                        タイトルを設定する
    --parent-thread <id>                   親スレッドに割り当てる
    --clear-parent-thread                  親の割り当てを削除する
    --section <id>                         セクションに移動する
    --clear-section                        セクションの割り当てを削除する
    --model <model>                        次のターン以降のスティッキーモデルを設定する
    --reasoning-level <level>              スティッキー推論レベルを設定する (プロバイダーに依存)
    --visibility <visibility>              表示または非表示を設定する
    --parent-notifications <value>         自動、スタック、またはオフを設定します (後の結果に適用されます)

  --section または --clear-section も指定されていない限り、親をクリアすると、前の親のセクションが継承されます。環境アーカイブによって解放された子も、元の親のセクションを継承します。

  モデルと推論の更新は、スレッドの現在のプロバイダー内に残ります。BB は、プロバイダーの現在のモデルカタログに対してそれらを検証し、次のターンに適用し、変更されるまで後のターンでも使用し続けます。

  bb thread regenerate-title [id]          タイトルを生成されたものに置き換えます
    --self                                 ターゲットの現在のスレッド

  regenerate-title は、スレッドタイトル AI サービス ([設定] → [AI サービス]) に、スレッドの最初のタスクメッセージ、最新のユーザーメッセージ、およびタスクの言語で書かれたエージェントの最新の応答から構築されたタイトルを要求します。タイトルがまだ適合しない限り、手動で設定されたものも含め、現在のタイトルを置き換えます。利用可能なサービスがない場合、または生成が失敗した場合でもタイトルは保持され、エラーにはその理由が示されます。bb は自然に再生することはありません。SDK: `threads.experimental_regenerateTitle({ threadId })`。

  bb thread read [id]                      既読マークを付ける
  bb thread unread [id]                    未読としてマークする
  bb thread reorder-pinned <id> [--after <id>] [--before <id>]

インタラクション:

  bb thread interactions list [id]         スレッドの保留中および過去のインタラクションをリストする
  bb thread interactions show <interaction-id> [id]
                                           Show one interaction (approval details, questions, or a plugin form's data)
  bb thread interactions approve <interaction-id> [id]
                                           Allow a command, file-change, plan, or tool-use approval
  bb thread interactions deny <interaction-id> [id]
                                           Deny an approval
  bb thread interactions grant <interaction-id> [id] --scope turn|session
                                           Grant a permission interaction
  bb thread interactions answer <interaction-id> [id] --choice <questionId=value> --text <questionId=text>
                                           Answer a provider's user question
  bb thread interactions respond <interaction-id> [id] --value '<json>'
                                           Answer a plugin form: a plugin's own request, or a request the agent raised through a provider (kind `<pluginId>/<name>`)
    --self                                 ターゲットの現在のスレッド (すべてのサブコマンド)
    --json                                 機械可読出力 (すべてのサブコマンド)

  `answer` は、`show` がオプションとマークした質問をスキップする場合があります。`show` はプラグインフォームの `Data` を出力するため、`--value` JSON を整形できます。プロバイダーのプラグイン定義のリクエストはキャンセルできません。元に戻すにはスレッドを停止します。

キューに入れられたメッセージ:

  bb thread queue list [<thread-id>] [--wait-holder plugin:<plugin-id>]
  bb thread queue create <thread-id> <message> [--file <path>] [--image <path>]
  bb thread queue update <thread-id> <message-id> [<message>] [--file <path>] [--image <path>]
                         [--send-at <when> | --clear-send-at] [--model <model>]
                         [--reasoning-level <level>] [--permission-mode <mode>]
                         [--service-tier <tier>]
                                           create and update also take --message-file <path>
  bb thread queue send <thread-id> <message-id> [--mode auto|steer]
  bb thread queue reorder <thread-id> <message-id> [--after <id>] [--before <id>]
  bb thread queue group <thread-id> <boundary-id> --prefix <comma-separated-ids>
  bb thread queue delete <thread-id> <message-id>

  `Sender` 列は、エージェントのスレッドとシステム通知を識別します。ユーザーメッセージでは空白のままにしておきます。SDK および `--json` には、`initiator` および `senderThreadId` が含まれます。SDK: `threads.queue.list` (すべてのスレッド) および `threads.queuedMessages.list|send|update|delete` (1 つのスレッド)。

  キューに入れられたメッセージは、まだディスパッチできなかったメッセージです。ディスパッチされるまで、タイムラインまたは `thread log` には存在しません。スレッドリストの行には `queuedWork: none|waiting|failed` が含まれます。すべての列には、`Waiting on` 列に入力された理由が含まれています (JSON の `waitingOn.kind`: `thread-busy`、`turn-starting`、`provisioning`、`host-offline`、`interaction`、`time` (`Send at` の場合)、`plugin` と `pluginId` の場合および理由、または`superseded` は、追い越された新しいメッセージを再試行します。これは自動的には送信されません)。スレッド ID のない `queue list` は、ワークスペース内のキューに入れられたすべての行をリストします。`--wait-holder plugin:<plugin-id>` は、1 つのプラグインが保持している行にそれを絞り込みます。

  `State` 列 (SDK および `--json` の `state`) は、`queued` (実行中のターンの次)、`scheduled` (`Send at` に進む)、`waiting` (入力された理由によって保持される)、`failed_retrying` (自動再試行が予約される)、`failed_exhausted` (再試行が費やされる) のいずれかです。あなたを待っています)、または `claimed` (ディスパッチ試行が送信中です)。

  失敗した行には、前回の待機時間ではなく失敗の理由が表示され、その後に回復コマンド `bb thread queue send <thread-id> <message-id>` が続きます。これを使用して、自動再試行が終了した後も含めて、すぐに再試行します。メッセージを編集しても、失敗は解消されず、再試行もトリガーされません。`--send-at` で新しい送信時間を設定すると、その時点で行が再試行されます。

  `queue update --send-at <when>` は行を新しい送信時刻に早めまたは遅く移動し、`--clear-send-at` はその送信時刻を削除して、他に保持されているものがなくなるとすぐに送信されます。どちらも、再試行を含め、まだ送信していない行に対して機能し、メッセージテキストを渡すときのメッセージテキストはオプションです。時間のみを変更すると、アプリ内で編集が継続され、テキストには影響しません。新しい時刻が到着すると、スケジュールされた送信と同じ方法で行がディスパッチされます。`message.dispatch` フックは引き続き適用され、ビジーなスレッドがその行を再びキューに入れます。SDK は、`input` の有無にかかわらず、`threads.queuedMessages.update` で `sendAt` (エポックミリ秒、またはクリアするには null) かかります。経過した時間は拒否されます。

  `queue update --model`、`--reasoning-level`、`--permission-mode`、および `--service-tier` は、行の実行内容を変更します。省略したフラグは行の現在の値を保持し、送信と同じチェック (マシンの許可上限、プロバイダーのレベル) が適用され、メッセージテキストはオプションです。他の行とグループ化された行は、その新しいオプションがそれらの行と一致しなくなる場合に拒否されます。まずグループを解除してください。SDK は、`threads.queuedMessages.update` と同じ 4 つのフィールドを受け取ります。

  `queue send` は、すべてのプラグインの待機と独自のスケジュールをバイパスして、行をディスパッチします。不変条件 (実行中のターン、未完了のワークスペース、未回答のインタラクション) は引き続き適用され、メッセージがヒットした場合は再びキューに入れられます。`--mode steer` は、同じ send-now バイパスを使用し、ステアとして行を再試行します。不変式はバイパスされないため、ワークスペースの準備ができるまでプロビジョニング行はキューに入れられたままになります。代わりに `queue delete` がそれを破棄します。どちらも常に許可されます。

  --compact-first は、`bb thread compact` と同じ /compact ターンを実行し、その後ろでメッセージをキューに入れるため、手動圧縮をサポートするプロバイダーのアイドルまたはエラーが発生したスレッドが必要です。--send-atと組み合わせることはできません。SDK は `threads.send` で `compactFirst: true` を受け取りますが、これも `mode: "steer"` を拒否します。

  --send-at は、ISO 8601 タイムスタンプ (2026-08-25T09:00、オフセットなしのローカル) または現在からの期間 (30 秒、10 分、2 時間、7 日) を受け取ります。すでに経過した時刻は、時刻のない単純な日付と同様に拒否されます。1 つのスレッド上で複数の行がキューに入れられるのは正常です。つまり、2 つのスケジュールされた送信が共存します。スケジュールされたスポーンは `pending` スレッドを作成し、期限が来るまで環境作業 (ワークツリーやセットアップスクリプト) を実行しません。`threads.spawn` および `threads.send` では、SDK はエポックミリ秒で `sendAt` かかります。

メッセージ内のアプリケーションリンク:

  `[Review note](reflect://note/Project%20X)` や `[Open issue](linear://issue/ABC-123)` などの明示的な Markdown リンクを使用します。受信ユーザーはリンクをクリックして表示デバイスで開きます。メッセージを送信またはレンダリングしてもアプリケーションは起動しません。単独のカスタムスキームテキストは自動リンクされません。

  ユーザーが [この BB サイトおよびデバイスでそのスキームを常に許可する] を選択しない限り、BB は起動前に質問します。[設定] → [一般] → [リンク] → [アプリリンク] で、保存した選択を取り消すことができます。実行可能な Web スキームと予約されたエディターアクションスキームはブロックされたままになります。既存のエディタファイルリンクは、ファイルを開く動作を維持します。デスクトップおよびネイティブモバイルクライアントには、アプリケーションリンクのサポート (モバイルブリッジバージョン 3) が必要です。古いクライアントでは更新メッセージが表示されます。Web ブラウザは独自の OS ハンドオフを処理するため、不足しているアプリケーションを確実に報告できません。
