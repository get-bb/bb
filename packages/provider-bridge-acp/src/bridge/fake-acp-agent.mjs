#!/usr/bin/env node

/**
 * Scripted fake ACP agent for bridge tests.
 *
 * Speaks just enough of the Agent Client Protocol to exercise the bridge:
 * initialize/session lifecycle, streamed message chunks, permission requests,
 * client fs writes, cancellation, and (env-gated) session/load support.
 *
 * Env knobs (passed by tests through thread/start envVars):
 * - FAKE_ACP_LOAD_SESSION=1  → advertise + accept session/load
 * - FAKE_ACP_FAIL_LOAD=1     → advertise session/load, then fail it
 * - FAKE_ACP_FORK_SESSION=1  → advertise + accept session/fork
 * - FAKE_ACP_FORK_LOG        → write the session/fork params as JSON
 * - FAKE_ACP_FORK_REUSE_SOURCE_ID=1
 *                            → return the source session id from session/fork
 * - FAKE_ACP_USAGE_ON_LOAD=1 → report context usage during session/load
 * - FAKE_ACP_USAGE_SESSION_ID
 *                            → override the usage notification session id
 * - FAKE_ACP_MODEL_LINES     → stdout for the agent's `--list-models` mode
 * - FAKE_ACP_MODEL_LIST_STDERR
 *                            → make `--list-models` fail with this stderr
 * - FAKE_ACP_MODEL_CONFIG=1  → advertise a model configOptions select
 * - FAKE_ACP_MODELS_FIELD=1  → advertise legacy ACP models state
 * - FAKE_ACP_THOUGHT_LEVEL_CONFIG=1
 *                            → advertise per-model effort configOptions
 * - FAKE_ACP_INITIAL_FAST    → set the initial Fast mode value
 * - FAKE_ACP_UNMAPPED_REASONING_CONFIG=1
 *                            → advertise unmapped thought_level values
 * - FAKE_ACP_SESSION_OPTIONS=1
 *                            → advertise an "approach" select and a "web"
 *                              boolean; "web" answers its setter with null
 * - FAKE_ACP_SESSION_OPTION_REJECTED_VALUE
 *                            → fail the "approach" setter for this value
 * - FAKE_ACP_ACCEPT_NATIVE_REASONING=1
 *                            → accept reasoning_effort config updates without
 *                              advertising a thought_level config option
 * - FAKE_ACP_SET_CONFIG_MODEL_ERROR=1
 *                            → fail session/set_config_option for model values
 * - FAKE_ACP_SET_CONFIG_MODEL_ERROR_VALUE
 *                            → fail session/set_config_option for one model
 * - FAKE_ACP_SET_CONFIG_FAST_ERROR=1
 *                            → fail session/set_config_option for Fast values
 * - FAKE_ACP_EMPTY_MODEL_RESULT=1
 *                            → answer model setters with an empty result
 * - FAKE_ACP_GROK_MODELS=1    → mirror Grok Build's model, reasoning_effort
 *                              and fast config options, with every model's
 *                              reasoning ladder in session/new `models._meta`
 * - FAKE_ACP_REQUEST_LOG     → append each client request as JSON
 * - FAKE_ACP_MODEL_COUNT=<n> → pad the catalog to n reasoning-capable models
 *                              (exercises large-catalog reasoning discovery)
 * - FAKE_ACP_AUTH_METHODS    → comma-separated auth method ids to advertise;
 *                              session creation requires authenticate first
 * - FAKE_ACP_TERMINAL_AUTH_ARGS
 *                            → also advertise a terminal auth method with
 *                              these space-separated args, only to a client
 *                              that enabled terminal authentication
 * - FAKE_ACP_AUTH_OPTIONAL=1 → advertise the auth methods but never require
 *                              authenticate (a signed-in agent, as Grok Build is)
 * - FAKE_ACP_SESSION_NEW_ERROR
 *                            → reject session/new with this message (-32603)
 * - FAKE_ACP_EXIT_ON_SESSION_NEW=<code>
 *                            → exit with this code when session/new arrives
 * - FAKE_ACP_SESSION_NEW_DELAY_MS=<ms>
 *                            → answer session/new only after this delay
 * - FAKE_ACP_LATE_MODEL      → add this model this long after session/new
 *   FAKE_ACP_LATE_MODEL_DELAY_MS=<ms>
 *                              in place of the second model; announce the
 *                              unchanged list at once and the new list later
 *                              with config_option_update, the way OpenCode
 *                              publishes plugin-loaded providers
 * - FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE=1
 *                            → write a usage_update and a message chunk for
 *                              the new session (plus one for a stale session
 *                              id) in the same chunk as the session/new and
 *                              session/fork responses
 * - FAKE_ACP_IGNORE_CANCEL=1 → never answer a prompt after session/cancel
 * - FAKE_ACP_STEERING=inject → advertise `_meta.steering.supported` and add
 *                              each `_session/steering` message to the running
 *                              prompt as a `steered:<text>` chunk
 * - FAKE_ACP_STEERING=prompt-required
 *                            → advertise steering but answer every
 *                              `_session/steering` with `promptRequired`
 * - FAKE_ACP_STEERING=refuse → advertise steering but fail every
 *                              `_session/steering` request
 * - FAKE_ACP_STEERING=inject-after-prompt | refuse-after-prompt
 *                            → answer `_session/steering` once the running
 *                              prompt has ended
 * - FAKE_ACP_STEERING=silent → never answer `_session/steering`
 * - FAKE_ACP_STEERING=unreadable
 *                            → answer with a result that has no outcome
 * - FAKE_ACP_STEERING=exit   → exit with code 7 on `_session/steering`
 * - FAKE_ACP_STEERING=grok   → take Grok Build's `_x.ai/interject`
 * - FAKE_ACP_STEERING=fx     → take fx's `session/prompt` marked
 *                              `_meta.fx.steer`, answered when the running
 *                              prompt ends
 * - FAKE_ACP_READY_FILE      → written once the agent process is up
 * - FAKE_ACP_LINGERING_DESCENDANT_HOLD
 *                            → spawn a descendant that ignores SIGTERM, so
 *                              process-tree cleanup outlasts the agent's exit,
 *                              and run this source in it (a test lifeline)
 * - FAKE_ACP_WRITE_PATH      → target path for the "write-file" prompt
 * - FAKE_ACP_LAUNCH_LOG      → append one line per process launch (used to
 *                              count model-discovery spawns in cache/TTL tests)
 * - FAKE_ACP_PROMPT_LOG      → append one JSON-encoded prompt text per request
 * - FAKE_ACP_PROMPT_ERROR=1  → reject every session/prompt request
 * - FAKE_ACP_LOST_SESSION_ERROR
 *                            → JSON-RPC error object; the first launched
 *                              process rejects every session/prompt with it,
 *                              as an agent that lost its session does
 * - FAKE_ACP_LOST_SESSION_FILE
 *                            → marker that limits the lost session to the
 *                              first launch
 * - FAKE_ACP_GROK_CONTEXT=1  → advertise Grok model _meta.totalContextTokens
 *                              and prompt-result _meta.usage
 * - FAKE_ACP_PROMPT_USAGE=1  → return ACP PromptResponse.usage, counted the
 *                              way Copilot counts it (input includes cache)
 * - FAKE_ACP_COMPACT_STOP_REASON
 *                            → stop reason returned for /compact
 * - FAKE_ACP_COMPACT_UPDATE_STATUS
 *                            → during /compact, send compaction_update
 *                              in_progress, then this status
 * - FAKE_ACP_COMPACT_UPDATE_ERROR
 *                            → error text for that terminal update
 * - FAKE_ACP_COMPACT_EXTENSION=1
 *                            → after answering /compact, report it with
 *                              Devin's _cognition.ai/compaction started and
 *                              completed notifications
 * - FAKE_ACP_RESUME_SESSION=1
 *                            → advertise and serve session/resume
 * - FAKE_ACP_ADDITIONAL_DIRECTORIES=1
 *                            → advertise sessionCapabilities.additionalDirectories
 * - FAKE_ACP_SYSTEM_PROMPT=1
 *                            → advertise sessionCapabilities.systemPrompt
 * - FAKE_ACP_AGENT_META=<json>
 *                            → advertise this object as agentCapabilities._meta
 * - FAKE_ACP_SESSION_BUSY_PROMPTS=<n>
 *                            → reject the first n prompts as session_busy
 *                              (omp's typed -32003 rejection)
 * - FAKE_ACP_DELETE_SESSION=1
 *                            → advertise and serve session/delete
 * - FAKE_ACP_MODEL_LIST_CWD_LOG
 *                            → write the `--list-models` working directory
 * - FAKE_ACP_SESSION_DELETE_LOG
 *                            → append the id passed to `session delete <id>`
 *
 * Prompt texts that script agent-initiated work after the turn has ended:
 * - "then-unprompted-stream"     → message chunks and a finished tool call
 * - "then-unprompted-permission" → a permission request, then its outcome
 * - "then-unprompted-ask-form"   → a form question after the turn ended
 * - "then-unprompted-open-tool"  → a tool call that stays in progress
 * - "then-unprompted-compaction" → a compaction_update in_progress, then
 *                                  completed
 * - "then-unprompted-finished-compaction"
 *                                → a completed update followed by stale progress
 * - "then-extension-compaction:<status>"
 *                                → Devin's _cognition.ai/compaction started,
 *                                  then <status>
 * - "hang-with-open-command"     → start a command, then hang until cancelled
 *                                  without ever closing it
 * - "run-command:<ms>"           → run a command for <ms>, then finish it and
 *                                  the prompt; with "then-hang", hang after the
 *                                  command until cancelled
 * - "silent-start:<text>"        → stay silent for 400 ms, and exit with code 70
 *                                  if a cancel arrives in that time
 * - "stop-reason:<reason>"       → end the turn with that stop reason
 * - "advertise-commands"         → advertise two slash commands, twice
 * - "ask-grok-question"          → ask two questions with Grok Build's
 *                                  `_x.ai/ask_user_question` request
 * - "ask-form"                   → ask a two-field form question
 * - "ask-form-too-large"         → ask a form with more fields than bb shows
 * - "request-edit-permission:<path>"
 *                                → ask permission to edit one file
 * - "request-permission-reject-only"
 *                                → ask permission offering only reject options
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

const failLoad = process.env.FAKE_ACP_FAIL_LOAD === "1";
const loadSession = process.env.FAKE_ACP_LOAD_SESSION === "1" || failLoad;
const forkSession = process.env.FAKE_ACP_FORK_SESSION === "1";
const closeSession = process.env.FAKE_ACP_CLOSE_SESSION === "1";
const deleteSession = process.env.FAKE_ACP_DELETE_SESSION === "1";
const systemPromptCapability = process.env.FAKE_ACP_SYSTEM_PROMPT === "1";
const agentMeta = process.env.FAKE_ACP_AGENT_META
  ? JSON.parse(process.env.FAKE_ACP_AGENT_META)
  : undefined;
const mcpHttpCapability = process.env.FAKE_ACP_MCP_HTTP === "1";
const additionalDirectories =
  process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES === "1";
const forkReuseSourceId = process.env.FAKE_ACP_FORK_REUSE_SOURCE_ID === "1";
const forkIdOnly = process.env.FAKE_ACP_FORK_ID_ONLY === "1";
const resumeIdOnly = process.env.FAKE_ACP_RESUME_ID_ONLY === "1";
let forkSerial = 0;
const usageOnLoad = process.env.FAKE_ACP_USAGE_ON_LOAD === "1";
const usageSessionId = process.env.FAKE_ACP_USAGE_SESSION_ID;
const modelConfig = process.env.FAKE_ACP_MODEL_CONFIG === "1";
const modelsField = process.env.FAKE_ACP_MODELS_FIELD === "1";
const thoughtLevelConfig = process.env.FAKE_ACP_THOUGHT_LEVEL_CONFIG === "1";
const grokContext = process.env.FAKE_ACP_GROK_CONTEXT === "1";
const grokSessionInfo = process.env.FAKE_ACP_GROK_SESSION_INFO === "1";
const promptUsage = process.env.FAKE_ACP_PROMPT_USAGE === "1";
const unmappedReasoningConfig =
  process.env.FAKE_ACP_UNMAPPED_REASONING_CONFIG === "1";
const acceptNativeReasoning =
  process.env.FAKE_ACP_ACCEPT_NATIVE_REASONING === "1";
const sessionOptionsConfig = process.env.FAKE_ACP_SESSION_OPTIONS === "1";
const sessionOptionRejectedValue =
  process.env.FAKE_ACP_SESSION_OPTION_REJECTED_VALUE;
let selectedApproach = "build";
let webSearchEnabled = false;
const setConfigModelError = process.env.FAKE_ACP_SET_CONFIG_MODEL_ERROR === "1";
const setConfigModelErrorValue =
  process.env.FAKE_ACP_SET_CONFIG_MODEL_ERROR_VALUE;
const setConfigFastError = process.env.FAKE_ACP_SET_CONFIG_FAST_ERROR === "1";
const emptyModelResult = process.env.FAKE_ACP_EMPTY_MODEL_RESULT === "1";
const modelConfigReply = process.env.FAKE_ACP_MODEL_CONFIG_REPLY;
const grokModels = process.env.FAKE_ACP_GROK_MODELS === "1";
const requestLog = process.env.FAKE_ACP_REQUEST_LOG;

function logPermissionResult(outcome) {
  if (requestLog) {
    appendFileSync(
      requestLog,
      `${JSON.stringify({ permissionResult: outcome })}\n`,
    );
  }
}
const hangInitialize = process.env.FAKE_ACP_HANG_INITIALIZE === "1";
const authMethods = (process.env.FAKE_ACP_AUTH_METHODS ?? "")
  .split(",")
  .map((method) => method.trim())
  .filter(Boolean);
const authOptional = process.env.FAKE_ACP_AUTH_OPTIONAL === "1";
const terminalAuthArgs = process.env.FAKE_ACP_TERMINAL_AUTH_ARGS;
const sessionNewError = process.env.FAKE_ACP_SESSION_NEW_ERROR;
const exitOnSessionNew = process.env.FAKE_ACP_EXIT_ON_SESSION_NEW;
const sessionNewDelayMs = Number(
  process.env.FAKE_ACP_SESSION_NEW_DELAY_MS ?? "0",
);
const updatesWithSessionResponse =
  process.env.FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE === "1";
const lateModel = process.env.FAKE_ACP_LATE_MODEL;
const lateModelDelayMs = Number(
  process.env.FAKE_ACP_LATE_MODEL_DELAY_MS ?? "0",
);
const ignoreCancel = process.env.FAKE_ACP_IGNORE_CANCEL === "1";
const steering = process.env.FAKE_ACP_STEERING;
let firstSteerGate = process.env.FAKE_ACP_FIRST_STEER_GATE;
const advertisesSessionSteering = [
  "inject",
  "prompt-required",
  "refuse",
  "inject-after-prompt",
  "refuse-after-prompt",
  "silent",
  "unreadable",
  "exit",
].includes(steering);
const resumeSession = process.env.FAKE_ACP_RESUME_SESSION === "1";
let sessionBusyPromptsLeft = Number(
  process.env.FAKE_ACP_SESSION_BUSY_PROMPTS ?? "0",
);
const UNPROMPTED_DELAY_MS = 150;
// `--list-models` is the agent's own model-list mode: the bridge derives its
// list command from the launch spec's agent binary plus `modelCli.listArgs`,
// so a list command can only ever be this binary.
if (process.argv.includes("--list-models")) {
  if (process.env.FAKE_ACP_MODEL_LIST_CWD_LOG) {
    writeFileSync(process.env.FAKE_ACP_MODEL_LIST_CWD_LOG, process.cwd());
  }
  if (process.env.FAKE_ACP_MODEL_LIST_STDERR) {
    process.stderr.write(`${process.env.FAKE_ACP_MODEL_LIST_STDERR}\n`);
    process.exit(1);
  }
  process.stdout.write(`${process.env.FAKE_ACP_MODEL_LINES ?? ""}\n`);
  process.exit(0);
}

const apiIndex = process.argv.indexOf("api");
if (apiIndex !== -1) {
  const statePath = process.env.FAKE_ACP_OPENCODE_PERMISSIONS_FILE;
  const [method, , flag, body] = process.argv.slice(apiIndex + 1);
  appendFileSync(
    process.env.FAKE_ACP_OPENCODE_API_LOG,
    `${process.argv.slice(apiIndex + 1, apiIndex + 3).join(" ")}\n`,
  );
  if (process.env.FAKE_ACP_KILL_AGENT_DURING_API === "1" && method === "GET") {
    process.kill(
      Number(readFileSync(process.env.FAKE_ACP_READY_FILE, "utf8")),
      "SIGKILL",
    );
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  if (method === "PATCH" && flag === "-d") {
    writeFileSync(statePath, JSON.stringify(JSON.parse(body).permissions));
  } else {
    process.stdout.write(
      JSON.stringify({
        data: { permissions: JSON.parse(readFileSync(statePath, "utf8")) },
      }),
    );
  }
  process.exit(0);
}

if (process.argv.slice(-3, -1).join(" ") === "session delete") {
  if (process.env.FAKE_ACP_SESSION_DELETE_LOG) {
    appendFileSync(
      process.env.FAKE_ACP_SESSION_DELETE_LOG,
      `${process.argv.at(-1)}\n`,
    );
  }
  process.exit(0);
}

const sessionId = `fake-sess-${process.pid}`;
const fakeModels = [
  { value: "fake/default", name: "Fake Default" },
  { value: "fake/strong", name: "Fake Strong" },
];

let activePromptId = null;
let initializingPromptId = null;
let grokContextUsed = 0;
let permissionRequestCount = 0;
let stuckAfterCancel = false;
let nextAgentRequestId = 1000;
let selectedModel = process.env.FAKE_ACP_INITIAL_MODEL ?? "fake/default";
let selectedEffort = "none";
let selectedFast = process.env.FAKE_ACP_INITIAL_FAST ?? "false";
let authenticatedMethod = null;
let activeSessionId = sessionId;
const pendingClientRequests = new Map();
let currentMcpServers = [];

const effortsByModel = new Map([
  ["fake/strong", ["none", "low", "medium", "high", "xhigh"]],
]);

const modelCount = Number(process.env.FAKE_ACP_MODEL_COUNT ?? "0");
for (let i = fakeModels.length; i < modelCount; i += 1) {
  const value = `fake/gen-${i}`;
  fakeModels.push({ value, name: `Fake Gen ${i}` });
  effortsByModel.set(value, ["low", "medium", "high"]);
}

process.on("SIGTERM", () => {
  process.exit(Number(process.env.FAKE_ACP_SIGTERM_EXIT_CODE ?? "0"));
});

if (process.env.FAKE_ACP_LINGERING_DESCENDANT_HOLD) {
  spawn(
    process.execPath,
    [
      "-e",
      [
        "process.on('SIGTERM', () => {});",
        process.env.FAKE_ACP_LINGERING_DESCENDANT_HOLD,
        "setInterval(() => {}, 1000);",
      ].join(" "),
    ],
    { stdio: "ignore" },
  );
}

if (process.env.FAKE_ACP_READY_FILE) {
  const readyFile = process.env.FAKE_ACP_READY_FILE;
  writeFileSync(readyFile + ".tmp", String(process.pid));
  renameSync(readyFile + ".tmp", readyFile);
}

if (process.env.FAKE_ACP_LAUNCH_LOG) {
  appendFileSync(process.env.FAKE_ACP_LAUNCH_LOG, `launch ${process.pid}\n`);
}

let lostSessionError = null;
if (
  process.env.FAKE_ACP_LOST_SESSION_ERROR &&
  process.env.FAKE_ACP_LOST_SESSION_FILE &&
  !existsSync(process.env.FAKE_ACP_LOST_SESSION_FILE)
) {
  writeFileSync(process.env.FAKE_ACP_LOST_SESSION_FILE, "");
  lostSessionError = JSON.parse(process.env.FAKE_ACP_LOST_SESSION_ERROR);
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function compactionUpdate(compactionId, status, error) {
  return {
    sessionUpdate: "compaction_update",
    compactionId,
    status,
    ...(error === undefined ? {} : { error }),
  };
}

function notifyExtensionCompaction(status, extra = {}) {
  send({
    jsonrpc: "2.0",
    method: "_cognition.ai/compaction",
    params: { status, sessionId: activeSessionId, ...extra },
  });
}

function notifyUpdate(update, targetSessionId = activeSessionId) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: targetSessionId, update },
  });
}

function messageChunk(text) {
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  };
}

function effortOptionForModel(model) {
  if (unmappedReasoningConfig) {
    return {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: "smart",
      options: [{ value: "smart" }, { value: "fast" }],
    };
  }
  const efforts = thoughtLevelConfig ? effortsByModel.get(model) : undefined;
  if (!efforts) {
    return undefined;
  }
  if (!efforts.includes(selectedEffort)) {
    selectedEffort = efforts[0];
  }
  return {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: selectedEffort,
    options: efforts.map((value) => ({ value })),
  };
}

const GROK_REASONING_MODELS = new Set(["grok-4.6", "claude-sonnet-4-6"]);
const GROK_EFFORTS = ["low", "medium", "high", "xhigh"];

function grokModelOptions() {
  return [
    { value: "default", name: "Auto" },
    { value: "composer-2.5", name: "Composer 2.5" },
    { value: "grok-4.6", name: "Grok 4.6" },
    { value: "grok-4.5", name: "Grok 4.5" },
    { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  ];
}

function grokModelMeta(modelId) {
  const fast = {
    id: "fast",
    name: "Speed",
    kind: "boolean",
    values: [
      { value: "false", name: "Standard" },
      { value: "true", name: "Fast" },
    ],
    currentValue: selectedFast,
  };
  if (!GROK_REASONING_MODELS.has(modelId)) {
    return modelId === "default" ? {} : { modelOptions: [fast] };
  }
  return {
    supportsReasoningEffort: true,
    reasoningEfforts: GROK_EFFORTS.map((value) => ({
      id: value,
      value,
      label: value,
      default: value === "high",
    })),
    reasoningEffort: "high",
    modelOptions: [fast],
  };
}

function grokConfigOptions() {
  const models = grokModelOptions();
  if (!models.some((model) => model.value === selectedModel)) {
    selectedModel = models[0].value;
  }
  const options = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: selectedModel,
      options: models,
    },
  ];
  if (GROK_REASONING_MODELS.has(selectedModel)) {
    options.push({
      id: "reasoning_effort",
      name: "Reasoning",
      category: "thought_level",
      type: "select",
      currentValue: selectedEffort,
      options: GROK_EFFORTS.map((value) => ({ value })),
    });
  }
  if (selectedModel !== "default") {
    options.push({
      id: "fast",
      name: "Fast",
      type: "select",
      currentValue: selectedFast,
      options: [{ value: "false" }, { value: "true" }],
    });
  }
  return options;
}

function sessionOptionConfigOptions() {
  return [
    {
      id: "approach",
      name: "Approach",
      description: "How the agent works on a task",
      category: "mode",
      type: "select",
      currentValue: selectedApproach,
      options: [
        { value: "build", name: "Build" },
        { value: "plan", name: "Plan", description: "Read only" },
      ],
    },
    {
      id: "web",
      name: "Web search",
      type: "boolean",
      currentValue: webSearchEnabled,
    },
  ];
}

function configOptions() {
  if (grokModels) {
    return grokConfigOptions();
  }
  if (sessionOptionsConfig) {
    return sessionOptionConfigOptions();
  }
  if (!modelConfig) {
    return undefined;
  }
  return [
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: true,
      options: [{ value: "build", name: "Build" }],
    },
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: selectedModel,
      options: fakeModels,
    },
    effortOptionForModel(selectedModel),
  ].filter(Boolean);
}

function configState() {
  const state = {};
  const options = configOptions();
  if (options !== undefined) {
    state.configOptions = options;
  }
  if (grokModels) {
    state.models = {
      currentModelId: selectedModel,
      availableModels: grokModelOptions().map((model) => ({
        modelId: model.value,
        name: model.name,
        _meta: grokModelMeta(model.value),
      })),
    };
  } else if (modelsField || grokContext) {
    state.models = {
      currentModelId: selectedModel,
      availableModels: fakeModels.map((model) => ({
        modelId: model.value,
        name: model.name,
        ...(grokContext ? { _meta: { totalContextTokens: 500_000 } } : {}),
      })),
    };
  }
  return state;
}

function requireAuthenticated(message) {
  if (
    authMethods.length === 0 ||
    authOptional ||
    authenticatedMethod !== null
  ) {
    return true;
  }
  // ACP's reserved auth-required error: code -32000 with this message.
  send({
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32000, message: "Authentication required" },
  });
  return false;
}

/**
 * A session response, optionally written in one chunk together with the
 * session's first updates (and one update for a session id this agent never
 * owned), the way an agent that starts streaming right away can.
 */
function sendSessionResponse(message, result) {
  const response = { jsonrpc: "2.0", id: message.id, result };
  if (!updatesWithSessionResponse) {
    send(response);
    return;
  }
  const update = (targetSessionId, body) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: targetSessionId, update: body },
  });
  process.stdout.write(
    [
      response,
      update(result.sessionId, {
        sessionUpdate: "usage_update",
        used: 12_345,
        size: 200_000,
      }),
      update("stale-session", {
        sessionUpdate: "usage_update",
        used: 1,
        size: 2,
      }),
      update(result.sessionId, messageChunk("hello-with-session-response")),
    ]
      .map((line) => JSON.stringify(line))
      .join("\n") + "\n",
  );
}

function requestClient(method, params) {
  nextAgentRequestId += 1;
  const id = nextAgentRequestId;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

async function handleFxSteer(message) {
  const running = activePromptId;
  if (running === null) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32600, message: "no running turn to steer" },
    });
    return;
  }
  notifyUpdate(messageChunk(`steered:${promptText(message.params?.prompt)}`));
  while (activePromptId === running) {
    await sleep(20);
  }
  send({
    jsonrpc: "2.0",
    id: message.id,
    result: { stopReason: "end_turn", _meta: { fx: { steering: "absorbed" } } },
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function promptText(prompt) {
  return (Array.isArray(prompt) ? prompt : [])
    .filter((block) => block && block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function captureMcpServers(message) {
  currentMcpServers = Array.isArray(message.params?.mcpServers)
    ? message.params.mcpServers
    : [];
}

async function handlePrompt(message) {
  if (stuckAfterCancel) {
    notifyUpdate(messageChunk("Queued for the next turn. (1 queued)"));
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { stopReason: "end_turn" },
    });
    return;
  }
  activePromptId = message.id;
  const text = promptText(message.params?.prompt);
  if (process.env.FAKE_ACP_PROMPT_LOG) {
    appendFileSync(
      process.env.FAKE_ACP_PROMPT_LOG,
      `${JSON.stringify(text)}\n`,
    );
  }

  if (sessionBusyPromptsLeft > 0) {
    sessionBusyPromptsLeft -= 1;
    activePromptId = null;
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: -32003,
        message: "Agent is already processing. Use steer or wait.",
        data: { reason: "session_busy" },
      },
    });
    return;
  }

  if (lostSessionError !== null) {
    activePromptId = null;
    send({ jsonrpc: "2.0", id: message.id, error: lostSessionError });
    return;
  }

  if (process.env.FAKE_ACP_PROMPT_ERROR === "1") {
    activePromptId = null;
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32000, message: "Fake prompt failure" },
    });
    return;
  }

  if (text === "/compact") {
    // OpenCode treats this exact prompt as a provider-local control.
    const compactMessage = process.env.FAKE_ACP_COMPACT_AGENT_MESSAGE;
    if (compactMessage !== undefined) {
      notifyUpdate(messageChunk(compactMessage));
    }
    const compactUpdateStatus = process.env.FAKE_ACP_COMPACT_UPDATE_STATUS;
    if (compactUpdateStatus !== undefined) {
      notifyUpdate(compactionUpdate("cmp-manual", "in_progress"));
      notifyUpdate(
        compactionUpdate(
          "cmp-manual",
          compactUpdateStatus,
          process.env.FAKE_ACP_COMPACT_UPDATE_ERROR,
        ),
      );
    }
    if (process.env.FAKE_ACP_COMPACT_EXTENSION === "1") {
      setTimeout(() => {
        notifyExtensionCompaction("started");
        notifyExtensionCompaction("completed", { summary: "manual summary" });
      }, UNPROMPTED_DELAY_MS);
    }
  } else if (text.includes("then-extension-compaction:")) {
    const status = text.split("then-extension-compaction:")[1].trim();
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyExtensionCompaction("started");
      setTimeout(() => {
        notifyExtensionCompaction(status, {
          summary: "Full conversation history saved at /tmp/history.jsonl",
          ...(status === "failed" ? { error: "summary model rejected" } : {}),
        });
      }, UNPROMPTED_DELAY_MS * 4);
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("then-unprompted-finished-compaction")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate(compactionUpdate("cmp-finished", "completed"));
      notifyUpdate(compactionUpdate("cmp-finished", "in_progress"));
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("then-unprompted-compaction")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate(compactionUpdate("cmp-idle", "in_progress"));
      setTimeout(() => {
        notifyUpdate(compactionUpdate("cmp-idle", "completed"));
      }, UNPROMPTED_DELAY_MS * 4);
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("request-external-directory-permission")) {
    // opencode's external_directory permission: the running edit tool asks
    // with the generic kind "other", a bare directory title, and
    // locations = [file, parentDir]. Mirrors get-bb/bb#1719.
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "write-tool-1",
      title: "Editing notes.md",
      kind: "edit",
      status: "pending",
      locations: [{ path: "/tmp/qa-1719/notes.md" }],
    });
    let outcome = "cancelled";
    try {
      const result = await requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: {
          toolCallId: "write-tool-1",
          title: "/tmp/qa-1719",
          kind: "other",
          locations: [
            { path: "/tmp/qa-1719/notes.md" },
            { path: "/tmp/qa-1719" },
          ],
          rawInput: {
            filepath: "/tmp/qa-1719/notes.md",
            parentDir: "/tmp/qa-1719",
          },
        },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      });
      outcome =
        result?.outcome?.outcome === "selected"
          ? result.outcome.optionId
          : "cancelled";
    } catch {
      outcome = "error";
    }
    notifyUpdate(messageChunk(`permission:${outcome}`));
  } else if (text.includes("request-edit-permission")) {
    const path = /request-edit-permission:(\S+)/.exec(text)?.[1] ?? "notes.md";
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "edit-tool-1",
      title: `Edit ${path}`,
      kind: "edit",
      status: "pending",
      locations: [{ path }],
    });
    let outcome = "cancelled";
    try {
      const result = await requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: {
          toolCallId: "edit-tool-1",
          title: `Edit ${path}`,
          kind: "edit",
          locations: [{ path }],
        },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
      });
      outcome =
        result?.outcome?.outcome === "selected"
          ? result.outcome.optionId
          : "cancelled";
    } catch {
      outcome = "error";
    }
    notifyUpdate(messageChunk(`permission:${outcome}`));
  } else if (text.includes("request-tool-permission:")) {
    permissionRequestCount += 1;
    const toolCallId = `perm-tool-${permissionRequestCount}`;
    const encoded = /request-tool-permission:(\S+)/.exec(text)?.[1] ?? "";
    const toolCall = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    );
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      status: "pending",
      ...toolCall,
    });
    let outcome = "cancelled";
    try {
      const result = await requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: { toolCallId, status: "pending", ...toolCall },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      outcome =
        result?.outcome?.outcome === "selected"
          ? result.outcome.optionId
          : "cancelled";
    } catch {
      outcome = "error";
    }
    notifyUpdate(messageChunk(`permission:${outcome}`));
  } else if (text.includes("permission-then-prompt-error")) {
    permissionRequestCount += 1;
    const toolCallId = `perm-err-tool-${permissionRequestCount}`;
    void requestClient("session/request_permission", {
      sessionId: activeSessionId,
      toolCall: {
        toolCallId,
        title: "Run failing command",
        kind: "execute",
        rawInput: { command: "echo hi" },
      },
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Deny", kind: "reject_once" },
      ],
    }).then(
      (result) => {
        if (requestLog) {
          appendFileSync(
            requestLog,
            `${JSON.stringify({ permissionResult: result })}\n`,
          );
        }
      },
      () => {},
    );
    await sleep(100);
    if (activePromptId === message.id) {
      activePromptId = null;
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32000,
          message: "Injected prompt failure after permission request",
        },
      });
    }
    return;
  } else if (text.includes("elicitation-then-prompt-error")) {
    void requestClient("elicitation/create", {
      sessionId: activeSessionId,
      mode: "form",
      message: "Should we continue?",
      requestedSchema: {
        type: "object",
        properties: {
          confirm: { type: "boolean", title: "Confirm" },
        },
        required: ["confirm"],
      },
    }).then(
      (result) => {
        if (requestLog) {
          appendFileSync(
            requestLog,
            `${JSON.stringify({ elicitationResult: result })}\n`,
          );
        }
      },
      () => {},
    );
    await sleep(100);
    if (activePromptId === message.id) {
      activePromptId = null;
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32000,
          message: "Injected prompt failure after elicitation request",
        },
      });
    }
    return;
  } else if (text.includes("request-permission")) {
    permissionRequestCount += 1;
    const toolCallId = `perm-tool-${permissionRequestCount}`;
    const command =
      /request-permission:(\S+)/.exec(text)?.[1] ?? "rm -rf /tmp/scratch";
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Run rm",
      kind: "execute",
      status: "pending",
      rawInput: { command },
    });
    let outcome = "cancelled";
    try {
      const result = await requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: {
          toolCallId,
          title: "Run rm",
          kind: "execute",
          rawInput: { command },
        },
        options: text.includes("request-permission-reject-only")
          ? [{ optionId: "no", name: "Deny", kind: "reject_once" }]
          : [
              { optionId: "yes", name: "Allow", kind: "allow_once" },
              {
                optionId: "always",
                name: "Always allow",
                kind: "allow_always",
              },
              { optionId: "no", name: "Deny", kind: "reject_once" },
            ],
      });
      outcome =
        result?.outcome?.outcome === "selected"
          ? result.outcome.optionId
          : "cancelled";
    } catch {
      outcome = "error";
    }
    logPermissionResult(outcome);
    notifyUpdate(messageChunk(`permission:${outcome}`));
  } else if (text.includes("permission-probe")) {
    let wrote = false;
    try {
      await requestClient("fs/write_text_file", {
        sessionId: activeSessionId,
        path: process.env.FAKE_ACP_WRITE_PATH,
        content: "permission probe\n",
      });
      wrote = true;
    } catch {}
    notifyUpdate(
      messageChunk(JSON.stringify({ wrote, args: process.argv.slice(2) })),
    );
    if (text.includes("hold")) return;
  } else if (text.includes("write-file")) {
    try {
      const result = await requestClient("fs/write_text_file", {
        sessionId: activeSessionId,
        path: process.env.FAKE_ACP_WRITE_PATH,
        content: "hello from agent\n",
      });
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new Error("Invalid fs/write_text_file response");
      }
      notifyUpdate(messageChunk("write:ok"));
    } catch {
      notifyUpdate(messageChunk("write:denied"));
    }
  } else if (text.includes("then-unprompted-stream")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate(messageChunk("unprompted one"));
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "unprompted-tool",
        title: "Background job",
        kind: "other",
        status: "in_progress",
      });
      notifyUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "unprompted-tool",
        status: "completed",
      });
      notifyUpdate(messageChunk(" unprompted two"));
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("then-unprompted-permission")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      void requestClient("session/request_permission", {
        sessionId: activeSessionId,
        toolCall: {
          toolCallId: "unprompted-permission-tool",
          title: "Deploy the build",
          kind: "execute",
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      }).then(
        (result) => {
          const outcome = result?.outcome;
          const text = `${outcome?.outcome === "selected" ? outcome.optionId : (outcome?.outcome ?? "none")}`;
          logPermissionResult(text);
          notifyUpdate(messageChunk(`permission:${text}`));
        },
        () => {
          logPermissionResult("error");
          notifyUpdate(messageChunk("permission:error"));
        },
      );
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("then-unprompted-ask-form")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      void requestClient("elicitation/create", {
        sessionId: activeSessionId,
        mode: "form",
        message: "Which environment?",
        requestedSchema: {
          type: "object",
          properties: { target: { type: "string", enum: ["staging", "prod"] } },
          required: ["target"],
        },
      })
        .catch((error) => ({ error: String(error) }))
        .then((result) => {
          if (requestLog) {
            appendFileSync(
              requestLog,
              `${JSON.stringify({ elicitationResult: result })}\n`,
            );
          }
        });
    }, UNPROMPTED_DELAY_MS);
  } else if (text.includes("advertise-commands")) {
    const availableCommands = [
      { name: "review", description: "Review the current diff" },
      { name: "web", description: "Search the web", input: { hint: "query" } },
    ];
    notifyUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands,
    });
    notifyUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands,
    });
    notifyUpdate(messageChunk("commands advertised"));
  } else if (text.includes("ask-grok-question")) {
    const result = await requestClient("_x.ai/ask_user_question", {
      sessionId: activeSessionId,
      toolCallId: "call-ask",
      questions: [
        {
          id: "indent",
          question: "Tabs or spaces?",
          options: [
            { id: "tabs", label: "tabs", description: "" },
            { id: "spaces", label: "spaces", description: "Four of them" },
          ],
          multiSelect: false,
        },
        {
          id: "langs",
          question: "Which languages?",
          options: [{ label: "Rust" }, { label: "Go" }],
          multiSelect: true,
        },
      ],
      mode: "default",
    }).catch((error) => ({ error: String(error) }));
    notifyUpdate(messageChunk(`grok-question:${JSON.stringify(result)}`));
  } else if (text.includes("ask-form")) {
    const droid = text.includes("ask-form-other-droid");
    const properties = text.includes("ask-form-other")
      ? {
          choice: {
            type: "string",
            enum: droid ? ["a", "b", "other"] : ["a", "b"],
          },
          [droid ? "choice_other" : "choice__other"]: { type: "string" },
        }
      : text.includes("ask-form-too-large")
        ? Object.fromEntries(
            Array.from({ length: 11 }, (_, index) => [
              `field${index}`,
              { type: "string" },
            ]),
          )
        : {
            strategy: {
              type: "string",
              title: "Strategy",
              enum: ["conservative", "balanced"],
            },
            dryRun: { type: "boolean", title: "Dry run" },
          };
    const required = droid ? ["choice"] : Object.keys(properties);
    const result = await requestClient("elicitation/create", {
      sessionId: activeSessionId,
      mode: "form",
      message: "How should I proceed?",
      requestedSchema: {
        type: "object",
        properties,
        ...(text.includes("ask-form-other-omp") ? {} : { required }),
      },
    }).catch((error) => ({ error: String(error) }));
    if (requestLog) {
      appendFileSync(
        requestLog,
        `${JSON.stringify({ elicitationResult: result })}\n`,
      );
    }
    notifyUpdate(messageChunk(`elicitation:${JSON.stringify(result)}`));
  } else if (text.includes("then-unprompted-open-tool")) {
    notifyUpdate(messageChunk("prompted reply"));
    setTimeout(() => {
      notifyUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "unprompted-open-tool",
        title: "Long build",
        kind: "other",
        status: "in_progress",
      });
    }, UNPROMPTED_DELAY_MS);
  } else if (text.startsWith("silent-start:")) {
    initializingPromptId = message.id;
    await sleep(400);
    initializingPromptId = null;
  } else if (text.includes("end-silently")) {
    notifyUpdate({ sessionUpdate: "usage_update", used: 100, size: 1000 });
  } else if (/run-command:(\d+)/.test(text)) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "running-command",
      title: "`sleep`",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "sleep" },
    });
    await sleep(Number(/run-command:(\d+)/.exec(text)[1]));
    if (activePromptId !== message.id) {
      return;
    }
    notifyUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "running-command",
      status: "completed",
      rawOutput: { output: "command-finished" },
    });
    if (text.includes("then-hang")) {
      return;
    }
    notifyUpdate(messageChunk("command-finished"));
  } else if (text.includes("wait-for-timer")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "timer",
      title: "Set timer",
      kind: "other",
      name: "schedule",
      status: "in_progress",
    });
    notifyUpdate(messageChunk("Waiting for the timer."));
    return;
  } else if (text.includes("hang-with-open-command")) {
    notifyUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "open-command",
      title: "`sleep 40`",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "sleep 40" },
    });
    return;
  } else if (text.includes("hang")) {
    // Stay pending until the client sends session/cancel.
    return;
  } else if (text.includes("die")) {
    process.exit(7);
  } else if (text.includes("slow")) {
    notifyUpdate(messageChunk(`echo:${text}`));
    await sleep(300);
  } else if (text.includes("echo-permission-env")) {
    notifyUpdate(
      messageChunk(`permission:${process.env.OPENCODE_PERMISSION ?? "unset"}`),
    );
  } else if (text.includes("echo-question-env")) {
    notifyUpdate(
      messageChunk(
        JSON.stringify({
          client: process.env.OPENCODE_CLIENT,
          question: process.env.OPENCODE_ENABLE_QUESTION_TOOL,
        }),
      ),
    );
  } else if (text.includes("echo-env:")) {
    const names = text.split("echo-env:")[1].trim().split(",").filter(Boolean);
    const values = Object.fromEntries(
      names.map((name) => [name, process.env[name] ?? null]),
    );
    notifyUpdate(messageChunk(`env:${JSON.stringify(values)}`));
  } else if (text.includes("echo-argv")) {
    // Lets bridge tests assert the launch args (e.g. the --model pin).
    notifyUpdate(messageChunk(`argv:${process.argv.slice(2).join(" ")}`));
  } else if (text.includes("self-switch-model")) {
    selectedModel = "fake/strong";
    notifyUpdate({ sessionUpdate: "config_option_update", ...configState() });
    notifyUpdate(messageChunk(`selected-model:${selectedModel}`));
  } else if (text.includes("echo-selected-model")) {
    notifyUpdate(messageChunk(`selected-model:${selectedModel}`));
  } else if (text.includes("echo-selected-effort")) {
    notifyUpdate(messageChunk(`selected-effort:${selectedEffort}`));
  } else if (text.includes("echo-selected-fast")) {
    notifyUpdate(messageChunk(`selected-fast:${selectedFast}`));
  } else if (text.includes("echo-auth-method")) {
    notifyUpdate(messageChunk(`auth-method:${authenticatedMethod ?? "none"}`));
  } else if (text.includes("echo-electron-run-as-node")) {
    notifyUpdate(
      messageChunk(
        `electron-run-as-node:${process.env.ELECTRON_RUN_AS_NODE ?? "missing"}`,
      ),
    );
  } else if (text.includes("echo-mcp-servers")) {
    const names = currentMcpServers
      .map((server) => server?.name)
      .filter((name) => typeof name === "string")
      .join(",");
    notifyUpdate(messageChunk(`mcp-servers:${names}`));
  } else if (text.includes("call-gateway-stdio")) {
    const { Client } =
      await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } =
      await import("@modelcontextprotocol/sdk/client/stdio.js");
    const server = currentMcpServers.find(({ name }) => name === "bb");
    const client = new Client({ name: "stdio-agent", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: server.command,
          args: server.args,
          env: Object.fromEntries(
            server.env.map(({ name, value }) => [name, value]),
          ),
        }),
      );
      const { tools } = await client.listTools();
      const tool = tools.find(({ name }) => name === "fake__echo");
      const result = await client.callTool({
        name: tool.name,
        arguments: { text: "stdio agent" },
      });
      notifyUpdate(messageChunk(result.content[0].text));
    } finally {
      await client.close();
    }
  } else if (text.includes("echo-mcp-server-config")) {
    notifyUpdate(
      messageChunk(`mcp-server-config:${JSON.stringify(currentMcpServers)}`),
    );
  } else {
    notifyUpdate(messageChunk(`echo:${text}`));
  }

  if (activePromptId === message.id) {
    activePromptId = null;
    grokContextUsed = text === "/compact" ? 2_904 : 7_504;
    const scriptedStopReason = /stop-reason:([a-z_]+)/.exec(text)?.[1];
    const stopReason =
      text === "/compact"
        ? (process.env.FAKE_ACP_COMPACT_STOP_REASON ?? "end_turn")
        : (scriptedStopReason ?? "end_turn");
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        stopReason,
        ...(grokContext
          ? {
              _meta: {
                usage: {
                  inputTokens: 17_504,
                  totalTokens: 17_531,
                  outputTokens: 27,
                  reasoningTokens: 19,
                  cachedReadTokens: 16_000,
                  cacheCreationTokens: 0,
                },
              },
            }
          : {}),
        ...(promptUsage
          ? {
              usage: {
                inputTokens: 22_869,
                outputTokens: 4,
                totalTokens: 22_873,
                thoughtTokens: 0,
                cachedReadTokens: 0,
                cachedWriteTokens: 22_865,
              },
            }
          : {}),
      },
    });
  }
}

async function handleMessage(message) {
  if (requestLog) {
    appendFileSync(requestLog, `${JSON.stringify(message)}\n`);
  }
  switch (message.method) {
    case "initialize":
      if (hangInitialize) {
        return;
      }
      if (grokModels) {
        selectedModel = "default";
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession,
            promptCapabilities: { image: false },
            ...(agentMeta === undefined ? {} : { _meta: agentMeta }),
            ...(mcpHttpCapability ? { mcpCapabilities: { http: true } } : {}),
            ...(forkSession ||
            resumeSession ||
            closeSession ||
            deleteSession ||
            additionalDirectories ||
            systemPromptCapability
              ? {
                  sessionCapabilities: {
                    ...(forkSession ? { fork: {} } : {}),
                    ...(resumeSession ? { resume: {} } : {}),
                    ...(closeSession ? { close: {} } : {}),
                    ...(deleteSession ? { delete: {} } : {}),
                    ...(additionalDirectories
                      ? { additionalDirectories: {} }
                      : {}),
                    ...(systemPromptCapability ? { systemPrompt: {} } : {}),
                  },
                }
              : {}),
          },
          ...(advertisesSessionSteering
            ? { _meta: { steering: { supported: true } } }
            : {}),
          ...(process.env.FAKE_ACP_AGENT_VERSION
            ? {
                agentInfo: {
                  name: "Fake ACP",
                  version: process.env.FAKE_ACP_AGENT_VERSION,
                },
              }
            : {}),
          ...(authMethods.length > 0
            ? {
                authMethods: [
                  ...authMethods.map((id) => ({ id, name: `Sign in (${id})` })),
                  ...(terminalAuthArgs !== undefined &&
                  message.params?.clientCapabilities?.auth?.terminal === true
                    ? [
                        {
                          id: "terminal.login",
                          name: "Terminal login",
                          type: "terminal",
                          args: terminalAuthArgs.split(" "),
                        },
                      ]
                    : []),
                ],
              }
            : {}),
        },
      });
      return;
    case "authenticate": {
      const methodId = message.params?.methodId;
      if (!authMethods.includes(methodId)) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32602, message: `unsupported auth: ${methodId}` },
        });
        return;
      }
      if (methodId === "xai.api_key" && !process.env.XAI_API_KEY) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32001, message: "XAI_API_KEY is required" },
        });
        return;
      }
      authenticatedMethod = methodId;
      send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }
    case "session/new":
      if (!requireAuthenticated(message)) {
        return;
      }
      if (exitOnSessionNew !== undefined) {
        process.exit(Number(exitOnSessionNew));
      }
      if (sessionNewError !== undefined) {
        const onceFile = process.env.FAKE_ACP_SESSION_NEW_ERROR_ONCE_FILE;
        if (onceFile === undefined || !existsSync(onceFile)) {
          if (onceFile !== undefined) {
            writeFileSync(onceFile, "");
          }
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: sessionNewError },
          });
          return;
        }
      }
      if (sessionNewDelayMs > 0) {
        await sleep(sessionNewDelayMs);
      }
      activeSessionId = sessionId;
      captureMcpServers(message);
      sendSessionResponse(message, {
        sessionId: activeSessionId,
        ...configState(),
      });
      if (lateModel !== undefined) {
        const lateSessionId = activeSessionId;
        notifyUpdate({
          sessionUpdate: "config_option_update",
          ...configState(),
        });
        setTimeout(() => {
          fakeModels.splice(1, 1, { value: lateModel, name: lateModel });
          notifyUpdate(
            { sessionUpdate: "config_option_update", ...configState() },
            lateSessionId,
          );
        }, lateModelDelayMs);
      }
      if (process.env.FAKE_ACP_STARTUP_BANNER !== undefined) {
        notifyUpdate(
          {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: process.env.FAKE_ACP_STARTUP_BANNER,
            },
          },
          activeSessionId,
        );
      }
      return;
    case "session/close":
      if (closeSession) {
        send({ jsonrpc: "2.0", id: message.id, result: {} });
      } else {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Unknown method session/close" },
        });
      }
      return;
    case "session/delete":
      if (deleteSession) {
        send({ jsonrpc: "2.0", id: message.id, result: {} });
      } else {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Unknown method session/delete" },
        });
      }
      return;
    case "session/load":
      if (
        process.env.FAKE_ACP_EXIT_ON_FIRST_LOAD &&
        !existsSync(process.env.FAKE_ACP_EXIT_ON_FIRST_LOAD)
      ) {
        writeFileSync(process.env.FAKE_ACP_EXIT_ON_FIRST_LOAD, "");
        process.exit(1);
      }
      if (!requireAuthenticated(message)) {
        return;
      }
      if (loadSession) {
        captureMcpServers(message);
        if (usageOnLoad) {
          notifyUpdate(
            { sessionUpdate: "usage_update", used: 24_000, size: 128_000 },
            usageSessionId ?? message.params?.sessionId,
          );
        }
        if (failLoad) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32000, message: "session/load failed" },
          });
        } else {
          activeSessionId = message.params?.sessionId;
          send({ jsonrpc: "2.0", id: message.id, result: configState() });
        }
      } else {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "session/load is not supported" },
        });
      }
      return;
    case "session/resume":
      if (!requireAuthenticated(message)) {
        return;
      }
      if (!resumeSession) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "session/resume is not supported" },
        });
        return;
      }
      captureMcpServers(message);
      activeSessionId = message.params?.sessionId;
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: resumeIdOnly ? {} : configState(),
      });
      return;
    case "session/fork":
      if (!requireAuthenticated(message)) {
        return;
      }
      if (!forkSession) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "session/fork is not supported" },
        });
        return;
      }
      if (process.env.FAKE_ACP_FORK_LOG) {
        writeFileSync(
          process.env.FAKE_ACP_FORK_LOG,
          JSON.stringify(message.params),
        );
      }
      activeSessionId = forkReuseSourceId
        ? message.params.sessionId
        : `fake-fork-${process.pid}-${++forkSerial}`;
      captureMcpServers(message);
      sendSessionResponse(message, {
        sessionId: activeSessionId,
        ...(forkIdOnly ? {} : configState()),
      });
      return;
    case "session/set_model": {
      const modelId = message.params?.modelId;
      const availableModels = grokModels ? grokModelOptions() : fakeModels;
      if (
        (!grokModels && !modelConfig && !modelsField) ||
        typeof modelId !== "string" ||
        !availableModels.some((model) => model.value === modelId)
      ) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32602, message: `model not found: ${modelId}` },
        });
        return;
      }
      selectedModel = modelId;
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: emptyModelResult ? {} : configState(),
      });
      return;
    }
    case "session/set_config_option": {
      const configId = message.params?.configId;
      const value = message.params?.value;
      if (configId === "model") {
        if (setConfigModelError || value === setConfigModelErrorValue) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "model config probe failed" },
          });
          return;
        }
        const availableModels = grokModels ? grokModelOptions() : fakeModels;
        if (
          (!grokModels && !modelConfig) ||
          typeof value !== "string" ||
          !availableModels.some((model) => model.value === value)
        ) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `model not found: ${value}` },
          });
          return;
        }
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            Number(process.env.FAKE_ACP_MODEL_DELAY_MS ?? "0"),
          ),
        );
        const previousConfig = configState();
        const previousModel = selectedModel;
        if (value !== "fake/strong" || modelConfigReply !== "stale") {
          selectedModel = value;
        }
        const result = emptyModelResult ? {} : configState();
        if (value === "fake/strong") {
          if (
            modelConfigReply === "stale" ||
            (modelConfigReply === "stale-once" && previousModel !== value)
          ) {
            send({ jsonrpc: "2.0", id: message.id, result: previousConfig });
            return;
          }
          if (modelConfigReply === "missing-model") {
            result.configOptions = result.configOptions?.filter(
              (option) => option.category !== "model",
            );
          }
          if (modelConfigReply === "missing-value") {
            const modelOption = result.configOptions?.find(
              (option) => option.category === "model",
            );
            if (modelOption) delete modelOption.currentValue;
          }
        }
        send({
          jsonrpc: "2.0",
          id: message.id,
          result,
        });
        return;
      }
      if (
        (configId === "effort" && !grokModels) ||
        (configId === "reasoning_effort" && grokModels)
      ) {
        const efforts = grokModels
          ? GROK_EFFORTS
          : effortsByModel.get(selectedModel);
        if (
          (!grokModels && !thoughtLevelConfig) ||
          typeof value !== "string" ||
          !efforts?.includes(value)
        ) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `effort not found: ${value}` },
          });
          return;
        }
        selectedEffort = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "fast" && grokModels) {
        if (setConfigFastError) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: "fast config update failed" },
          });
          return;
        }
        if (value !== "false" && value !== "true") {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `fast mode not found: ${value}` },
          });
          return;
        }
        selectedFast = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "approach" && sessionOptionsConfig) {
        if (value === sessionOptionRejectedValue) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `approach unavailable: ${value}` },
          });
          return;
        }
        selectedApproach = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      if (configId === "web" && sessionOptionsConfig) {
        webSearchEnabled = value === true;
        send({ jsonrpc: "2.0", id: message.id, result: null });
        return;
      }
      if (configId === "reasoning_effort" && acceptNativeReasoning) {
        if (typeof value !== "string") {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32602, message: `effort not found: ${value}` },
          });
          return;
        }
        selectedEffort = value;
        send({ jsonrpc: "2.0", id: message.id, result: configState() });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: `Unknown config ${configId}` },
      });
      return;
    }
    case "session/prompt":
      if (steering === "fx" && message.params?._meta?.fx?.steer === true) {
        await handleFxSteer(message);
        return;
      }
      await handlePrompt(message);
      return;
    case "_x.ai/session/info":
      if (!grokSessionInfo) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          result: {
            sessionId: message.params?.sessionId,
            context: { used: grokContextUsed, total: 500_000 },
          },
        },
      });
      return;
    case "_x.ai/interject":
      notifyUpdate(messageChunk(`steered:${message.params?.text}`));
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { result: { status: "queued" } },
      });
      return;
    case "_session/steering": {
      if (firstSteerGate) {
        const gate = firstSteerGate;
        firstSteerGate = undefined;
        while (!existsSync(gate)) await sleep(10);
      }
      if (steering === "silent") {
        return;
      }
      if (steering === "exit") {
        process.exit(7);
      }
      if (steering === "unreadable") {
        send({ jsonrpc: "2.0", id: message.id, result: { ok: true } });
        return;
      }
      if (steering?.endsWith("-after-prompt")) {
        while (activePromptId !== null) await sleep(20);
        await sleep(100);
      }
      if (steering === "inject-after-prompt") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: { outcome: "injected" },
        });
        return;
      }
      if (steering === "refuse" || steering === "refuse-after-prompt") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: "steering failed" },
        });
        return;
      }
      if (steering === "inject" && activePromptId !== null) {
        notifyUpdate(
          messageChunk(`steered:${promptText(message.params?.prompt)}`),
        );
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: { outcome: "injected" },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { outcome: "promptRequired", reason: "noRunningTurn" },
      });
      return;
    }
    case "session/cancel":
      if (initializingPromptId !== null) {
        process.exit(70);
      }
      if (ignoreCancel) {
        // An agent that never settles a cancelled prompt.
        return;
      }
      if (activePromptId !== null) {
        const id = activePromptId;
        activePromptId = null;
        if (process.env.FAKE_ACP_CANCEL_ERROR === "1") {
          stuckAfterCancel = true;
          send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32603,
              message:
                "Internal error: 'NoneType' object has no attribute 'startswith'",
            },
          });
          return;
        }
        send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
      }
      return;
    default:
      if (message.id !== undefined) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `Unknown method ${message.method}` },
        });
      }
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id !== undefined && message.method === undefined) {
    const pending = pendingClientRequests.get(message.id);
    if (pending) {
      pendingClientRequests.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message ?? "client error"));
      } else {
        pending.resolve(message.result);
      }
    }
    return;
  }
  void handleMessage(message);
});
rl.on("close", () => {
  process.exit(0);
});
