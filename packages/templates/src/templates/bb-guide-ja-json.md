---
kind: instruction
title: bb Guide JSON Output
summary: The --json contract for core bb commands, including output shapes and the error envelope.
intent: Let agents parse bb output on the first try instead of probing its shape.
editingNotes: Every shape here must match real command output. The CLI help JSON lines come from apps/cli/src/json-shapes.ts, and a CLI test fails when that file and this chapter disagree.
---
JSON出力

プラグインオーサリングツール (`bb plugin new`、`types`、`migrate`、`build`、`dev`、`run`、`logs`、`update`) を除くすべてのコアコマンドは --json を受け入れます。成功すると、1 つの JSON 値が stdout に出力され、0 で終了します。stdout には他に何も書き込まれません。

エラー

失敗したコマンドはゼロ以外で終了します。--json を使用すると、このエンベロープを標準出力に出力し、読み取り可能なメッセージを標準エラー出力に出力します。

  {"ok": false、"error": {"code": "unknown_option"、"message": "..."、"hint": "..."}}

`hint` は、bb が修正 (追加するフラグ、最も近いコマンドまたはオプション、または使用行) を知っている場合にのみ存在します。呼び出しの間違いのコード:unknown_command、unknown_option、missing_required、unexpected_argument、invalid_value、missing_command。失敗したサーバー要求では、thread_not_found やterminal_output_unavailable などのサーバーのエラーコードが使用されます。それ以外の場合、コードは http_<status> またはエラーになります。

1 つのマシンまたはマーケットプレイスが失敗したバッチや、ロードまたはロールバックに失敗したプラグインなど、結果がそれ自体の失敗を報告するコマンドは、エンベロープの代わりにその結果を出力し、依然としてゼロ以外で終了します。そのメッセージは標準エラー出力にあります。

読み取りではなく動作するコマンドは、`{ok: true, progress, ...}` を出力します。`progress: "complete"` は作業が完了したことを意味します。`"in-progress"` は、サーバーがそれを受け入れ、まだ実行中であることを意味します (マシンがまだ削除中であるか、スレッドが停止中であるなど)。どちらも出口 0 であり、読み取り可能な出力にはどちらであるかが示されます。失敗した操作は常にゼロ以外で終了します。

標準出力のみを解析します。`2>&1` は読み取り可能なメッセージを JSON に混合し、`2>/dev/null` はそれを非表示にします。フィールドを読み取る前に、終了コードを確認するか、`.ok == false` をテストしてください。

形状

リストコマンドは 1 つのラッパーを共有しません。ほとんどは単独の配列を出力します。それをいくつか包みます。示されているフィールドを超えるフィールドが存在します。これらはスクリプトで使用されるものです。最もよく解析されたコマンドの `--help` は同じ形状で終わります。

  bb status --json
    {project: {id, name} | null, thread: {id, status, title, parentThreadId, environment: {hostId, display} | null} | null, childThreads: [{id, status, title}] | null, pendingTodos, pluginsNeedingAttention: [{id, status}], dataDir}

  bb thread list --json
    [{id, projectId, environmentId, providerId, title, status, parentThreadId, sectionId, visibility, archivedAt, pinnedAt, createdAt, updatedAt, activity}]    (単独の配列。タイトルは null にすることもできます)

  bb thread show <id> --json
    {thread: {id, status, archivedAt, title, projectId, environmentId, parentThreadId, ...}, executionOptions: {model, reasoningLevel, serviceTier, permissionMode, ...} | null, environment: {id, hostId, path, branchName, ...} | null, pendingTodos}    (スレッドフィールドは .thread の下にあります。status は実行状態、archivedAt はスレッドがアーカイブされていない限り null、executionOptions は次のターンで使用されるものです)

  bb thread log <id> --json
    [{id, seq, type, createdAt, threadId, scope, data}]    (生のイベントのベア配列、最も古いものから順、--after-seq <seq> のページ); --message の場合: 会話行の {message, before, after}

  bb thread output <id> --json
    {output}

  bb thread archive <id> --json
    {ok, threadId, alreadyArchived, archivedAt, archivedThreadIds}    (archivedThreadIds には、この呼び出しがアーカイブされたスレッドのみがリストされます)

  bb thread spawn ... --json
    the created thread: {id, status, title, projectId, environmentId, ...}

  bb thread tell <id> ... --json
    {threadId, ...delivery outcome}

  bb thread wait <id> --json
    {threadId, matched: true, target}

  bb thread count --json
    {total}

  bb thread search <query> --json
    {active: {total, totalCapped, results}, archived: {total, totalCapped, results}}    (一致するスレッドの合計数は最大 100 です。より多く一致すると totalCapped が true になります)

  bb prompt-history list --json
    {entries: [{id, createdAt, input, projectId, threadId, scope}], nextCursor: string | null}

  bb thread section list --json
    [{id, name, createdAt, updatedAt}]

  bb thread queue list <id> --json, bb thread interactions list <id> --json, bb thread history <id> --json
    bare arrays

  bb project list --json
    [{id, kind, name, gitRemoteUrl, sources: [{id, hostId, path, isDefault}]}]    (単独の配列)

  bb project show <id> --json
    {id, kind, name, gitRemoteUrl, sources}

  bb machine list --json
    [{id, name, type, status, lifecycle, maxPermissionMode, lastSeenAt}]    (単独の配列)

  bb provider list --json
    [{id, displayName, available, capabilities, reasoningLevels, serviceTiers}]    (単独の配列)

  bb provider models [providerId] --json
    [{id, model, displayName, supportedReasoningEfforts, defaultReasoningEffort, supportedServiceTiers?, isDefault}]    (単独の配列)

  bb environment list --json
    [{id, name, projectId, hostId, path, branchName, status, lifecycle}]    (単独の配列)

  bb environment show <id> --json
    {id, name, projectId, hostId, path, branchName, baseBranch, status, lifecycle}

  bb terminal list --thread <id> --json
    {sessions: [{id, title, status, exitCode, closeReason, cols, rows}]}    (.sessions でラップされています)

  bb terminal output <terminalId> --json
    {chunks: [{seq, dataBase64}], nextSeq, truncated, status, exitCode, closeReason}    (チャンクデータはbase64、コマンドが終了するとステータスは「終了」になります)

  bb terminal run --machine <id-or-name> --cwd <path> ... --json
    {terminalId, hostId, environmentId, cwd, status, observation, exitCode, closeReason, output, truncated, nextSeq}    (観察は「終了」、「一致」、または「タイムアウト」です。出力はターミナルエスケープが削除されたプレーンテキスト、またはマシンが保持しなくなった場合は null)

  bb terminal wait <terminalId> ... --json
    {terminalId, hostId, environmentId, cwd, status, observation, exitCode, closeReason, output, truncated, nextSeq}    (ターミナルランと同じ形状)

  bb plugin list --json
    {plugins: [{id, version, enabled, status, source, rootDir}]}    (.plugins にラップされています)

  bb skill list --json
    {skills: [{id, name, description, scope, providers, filePath}]}    (.skills でラップされます。プロバイダーには、スキルファイルを読み取るすべてのプロバイダーがリストされます。[] は bb スキルです)

  bb marketplace list --json
    bare array

  bb settings show --json
    one object keyed by settings area (generalSettings, serverAccess, keybindings, experiments, appearance, ...)

  bb guide commands [group] --json
    {chapter, commands: [{path, aliases, arguments, options, description}]}

プラグインによって提供されたコマンドは、`bb <command> --help` 内の独自の JSON とプラグインのスキルを文書化します。
