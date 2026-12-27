# Environment variables in Codex threads

The Codex app-server gets the thread's whole environment: machine and project
variables, GitHub credentials, and plugin values such as the Account Pooler
token.

Codex's `shell_environment_policy` then decides which of them reach the agent's
commands. The default passes all of them. An `exclude` such as `["*TOKEN*"]`
removes the matching ones, so check that policy first when a variable is
missing.

bb always sets these, whatever the policy says, so the `bb` CLI keeps working:
`BB_THREAD_ID`, `BB_PROJECT_ID`, `BB_ENVIRONMENT_ID`, `BB_THREAD_STORAGE`,
`BB_CLI`, `BB_SERVER_URL`, and `BB_HOST_DAEMON_PORT`.

`BB_THREAD_TOKEN` is not forced. When an exclude removes it, the agent's `bb`
calls still work, but are recorded as plain CLI calls rather than calls from the
thread.
