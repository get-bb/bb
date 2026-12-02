import { getLocale, t } from "./i18n/index.js";

export const JSON_SHAPE_BY_COMMAND_PATH: Readonly<Record<string, string>> = {
  status:
    "{project: {id, name} | null, thread: {id, status, title, parentThreadId, environment: {hostId, display} | null} | null, childThreads: [{id, status, title}] | null, pendingTodos, pluginsNeedingAttention: [{id, status}], dataDir}",
  "thread list":
    "[{id, projectId, environmentId, providerId, title, status, parentThreadId, sectionId, visibility, archivedAt, pinnedAt, createdAt, updatedAt, activity}]    (bare array; title can be null)",
  "thread show":
    "{thread: {id, status, archivedAt, title, projectId, environmentId, parentThreadId, ...}, executionOptions: {model, reasoningLevel, serviceTier, permissionMode, ...} | null, environment: {id, hostId, path, branchName, ...} | null, pendingTodos}    (thread fields are under .thread; status is the run state, archivedAt is null unless the thread is archived; executionOptions is what the next turn uses)",
  "thread log":
    "[{id, seq, type, createdAt, threadId, scope, data}]    (bare array of raw events, oldest first; page with --after-seq <seq>); with --message: {message, before, after} of conversation rows",
  "thread output": "{output}",
  "thread archive":
    "{ok, threadId, alreadyArchived, archivedAt, archivedThreadIds}    (archivedThreadIds lists only threads this call archived)",
  "thread spawn":
    "the created thread: {id, status, title, projectId, environmentId, ...}",
  "thread wait": "{threadId, matched: true, target}",
  "thread search":
    "{active: {total, totalCapped, results}, archived: {total, totalCapped, results}}    (total counts matching threads up to 100; totalCapped is true when more match)",
  "prompt-history list":
    "{entries: [{id, createdAt, input, projectId, threadId, scope}], nextCursor: string | null}",
  "project list":
    "[{id, kind, name, gitRemoteUrl, sources: [{id, hostId, path, isDefault}]}]    (bare array)",
  "machine list":
    "[{id, name, type, status, lifecycle, maxPermissionMode, lastSeenAt}]    (bare array)",
  "provider list":
    "[{id, displayName, available, capabilities, reasoningLevels, serviceTiers}]    (bare array)",
  "provider models":
    "[{id, model, displayName, supportedReasoningEfforts, defaultReasoningEffort, supportedServiceTiers?, isDefault}]    (bare array)",
  "environment list":
    "[{id, name, projectId, hostId, path, branchName, status, lifecycle}]    (bare array)",
  "environment show":
    "{id, name, projectId, hostId, path, branchName, baseBranch, status, lifecycle}",
  "terminal list":
    "{sessions: [{id, title, status, exitCode, closeReason, cols, rows}]}    (wrapped in .sessions)",
  "terminal output":
    '{chunks: [{seq, dataBase64}], nextSeq, truncated, status, exitCode, closeReason}    (chunk data is base64; status is "exited" once the command has finished)',
  "terminal run":
    '{terminalId, hostId, environmentId, cwd, status, observation, exitCode, closeReason, output, truncated, nextSeq}    (observation is "exited", "matched", or "timed-out"; output is plain text with terminal escapes removed, or null once the machine no longer keeps it)',
  "terminal wait":
    "{terminalId, hostId, environmentId, cwd, status, observation, exitCode, closeReason, output, truncated, nextSeq}    (same shape as terminal run)",
  "plugin list":
    "{plugins: [{id, version, enabled, status, source, rootDir}]}    (wrapped in .plugins)",
  "skill list":
    "{skills: [{id, name, description, scope, providers, filePath}]}    (wrapped in .skills; providers lists every provider that reads the skill file, [] for bb skills)",
};

const jaShapeNotes: Readonly<Record<string, string>> = {
  "bare array": "配列そのもの",
  "bare array; title can be null": "配列そのもの。title は null の可能性あり",
  "thread fields are under .thread; status is the run state, archivedAt is null unless the thread is archived; executionOptions is what the next turn uses":
    ".thread 配下にスレッドのフィールドがあります。status は実行状態、archivedAt はスレッドがアーカイブされていない限り null です。executionOptions は次のターンで使用される内容です",
  "bare array of raw events, oldest first; page with --after-seq <seq>":
    "生イベントの配列そのもの。古い順。--after-seq <seq> でページングします",
  "archivedThreadIds lists only threads this call archived":
    "archivedThreadIds にはこの呼び出しでアーカイブしたスレッドのみが含まれます",
  "total counts matching threads up to 100; totalCapped is true when more match":
    "total は最大 100 件までの一致スレッド数です。totalCapped は一致件数がそれを超える場合に true になります",
  "wrapped in .sessions": ".sessions でラップされます",
  'chunk data is base64; status is "exited" once the command has finished':
    'チャンクの data は base64 です。コマンド終了後は status が "exited" になります',
  'observation is "exited", "matched", or "timed-out"; output is plain text with terminal escapes removed, or null once the machine no longer keeps it':
    'observation は "exited"、"matched"、または "timed-out" です。output はターミナルエスケープを除去したプレーンテキストで、マシンが保持しなくなると null になります',
  "same shape as terminal run": "terminal run と同じ形式",
  "wrapped in .plugins": ".plugins でラップされます",
  "wrapped in .skills; providers lists every provider that reads the skill file, [] for bb skills":
    ".skills でラップされます。providers はスキルファイルを読み取るすべてのプロバイダーを一覧表示し、bb スキルの場合は [] です",
};

function localizeShape(shape: string): string {
  if (getLocale() === "en") return shape;
  return shape
    .replace(/\(([^()]*)\)/gu, (match, note: string) =>
      jaShapeNotes[note] === undefined ? match : `(${jaShapeNotes[note]})`,
    )
    .replace(/^the created thread: /u, "作成されたスレッド: ")
    .replace(/\); with --message: /u, ")。--message 指定時: ")
    .replace(/ of conversation rows$/u, "（会話の行）");
}

export function jsonShapeHelp(commandPath: string): string | null {
  const shape = JSON_SHAPE_BY_COMMAND_PATH[commandPath];
  return shape === undefined
    ? null
    : `\n${t("json.shape", { shape: localizeShape(shape) })}\n${t("json.errors")}`;
}
