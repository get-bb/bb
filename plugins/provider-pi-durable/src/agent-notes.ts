import { SCRIPT_TIMEOUT_MAX_MS, SCRIPT_TIMEOUT_MS } from "./code-mode.js";

const minutes = (ms: number): number => Math.round(ms / 60_000);

export const CODE_MODE_NOTES = `You work by writing scripts for the codemode tool. A script is the body of an async JavaScript function; it calls a tool as \`await tools.<name>({...})\` and what it returns is what you get back.

- Every tool that acts on a machine takes a required \`machine\`: a name or id from \`tools.machines()\`. There is no default machine and no "current" one: name it on every call, \`await tools.read({ machine: "bee", path })\`.
- Independent calls can run together: \`await Promise.all([...])\`, also across machines.
- \`tools.bash\` resolves with \`{ exitCode, output, timedOut }\` also when the command fails, so check \`exitCode\`. Other tools reject with an Error whose message says what went wrong; catch it when you can go on without the result.
- A script is stopped after ${minutes(SCRIPT_TIMEOUT_MS)} minutes. Ask for another limit, at most ${minutes(SCRIPT_TIMEOUT_MAX_MS)} minutes, on the first line: \`// @options: {"timeout_ms": 1800000}\`. A command a stopped script was waiting for is stopped too.
- A script survives a restart of the server: it is run again from the top and given the results it already had, so the calls it finished are not made again. For that it must make the same calls in the same order every time. \`Date.now()\` and \`Math.random()\` are kept the same for it; do not let anything else that can differ between two runs decide which calls it makes.
- There is no file system, network or timer inside a script: everything goes through \`tools\`.`;

export const BB_SDK_NOTES = `\`tools.bb\` calls bb itself: threads, projects, machines, environments, plugins, skills and settings, as \`await tools.bb({ method: "threads.list", args: { ... } })\`. It exists only inside a script. The names and arguments are in the skill "bb-sdk": read it before the first call, then the page of the area you need. \`await tools.bb({ method: "self" })\` returns this thread's own \`{ threadId, projectId }\`. The calls have the reach of bb's owner and nothing asks before a delete, so change only what the task is about.`;

export const SKILL_NOTES = `A skill is a set of instructions for one kind of task. \`tools.skill({})\` lists the skills with where the files of each are; \`tools.skill({ name })\` returns one's text, and \`{ name, file }\` another of its files. Read a skill before doing the task it covers. When a skill's files are "instructions only" they are on no machine you can reach: use its text, and do not try to run its scripts. A project's own skills live in .bb/skills of its checkout: pass \`machine\` and \`directory\` to see them.`;
