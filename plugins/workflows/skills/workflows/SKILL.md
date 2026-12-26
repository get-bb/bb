---
name: workflows
description: "Writes and runs durable bb workflows: scripts that fan work out to many agent threads, run it in stages, and check the results. Use only when the user explicitly asks for a workflow or multi-agent orchestration, or when inspecting, stopping, or resuming a run. An ordinary task, even a large one, isn't a reason to start one."
---

# bb workflows

A workflow is a JavaScript script that controls ordinary bb worker threads: it
fans work out, moves items through stages, checks results, and returns data.
Each worker costs a full agent run, so write the smallest workflow that covers
the request.

The plugin is off on fresh installations (`bb plugin enable workflows`). Runs
and validation need a project thread with an environment. A bb harness thread
has none and can't run or validate one, inline script or not; say so.

## Steps

1. Look at the task and repository before you decide on the work list.
2. If you name a provider, model, or reasoning level, check it in the live
   catalog. Never guess an ID or give part of the set.

   ```sh
   bb provider list --environment "$BB_ENVIRONMENT_ID" --json
   bb provider models <provider-id> --environment "$BB_ENVIRONMENT_ID" --selected-model <model-id> --json
   ```

   `--selected-model` also discovers levels for a model that shows
   `reasoningDiscovery: "unknown"`.

3. Write the script.
4. Validate, then run, the same source:

   ```sh
   bb workflows validate --file .bb/workflows/review-change.js
   bb workflows run --file .bb/workflows/review-change.js --args '{"items":[]}'
   ```

   The CLI takes `--script`, `--file`, or `--name`. The agent tool takes
   `script`, `scriptPath`, or `name`.

5. Copy the tool's `previewDirective` into your reply exactly once, on its own
   line, unchanged.
6. Follow progress with `bb workflows status`. History can hold full prompts and
   results, so write pages of it to a file and read what you need.
7. Report from the status or history you read, not from what you expect
   happened.

## Minimal script

```js
export const meta = {
  name: "review-change",
  description: "Review a change and verify the findings",
  phases: [{ title: "Review" }, { title: "Verify" }],
};
const results = await pipeline(
  args.items,
  (item) => agent("Review " + item, { phase: "Review" }),
  (review, item) =>
    agent("Verify this review for " + item + ":\n" + review, {
      phase: "Verify",
    }),
);
return results;
```

- It is JavaScript, not TypeScript, and starts with a literal `meta` object.
  Every `phase` must match one in `meta`.
- The script has no files, shell, network, imports, clock, or randomness. The
  workers have their normal tools and permissions.
- Use `pipeline` for independent items with several stages. Use a parallel
  barrier only when the next stage needs every earlier result.
- Give an agent a schema when a later stage reads its result. It then returns
  the value through the workflow result tool.
- When you limit coverage, log what was left out.

## Read when needed

- [references/authoring.md](references/authoring.md): write or change source,
  schemas, agent options, or nested workflows.
- [references/orchestration.md](references/orchestration.md): design pipelines,
  barriers, verification, panels, or loops.
- [references/runs.md](references/runs.md): validate, start, inspect, stop, or
  resume a run, or change its limits.
