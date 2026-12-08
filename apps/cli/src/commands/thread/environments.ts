import { Command } from "commander";
import type { ThreadEnvironmentLinksResponse } from "@bb/server-contract";
import { action } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import { outputJson } from "../../command-result.js";
import { printBorderlessTable } from "../../table.js";
import { requireThreadIdOrSelf } from "../helpers.js";

interface ThreadEnvironmentOptions {
  self?: boolean;
  json?: boolean;
}

function printLinks(result: ThreadEnvironmentLinksResponse): void {
  if (result.environments.length === 0) {
    console.log("No work environments");
    return;
  }
  printBorderlessTable(
    {
      head: ["Environment", "Link", "Since"],
      colWidths: [20, 10, 26],
      trimTrailingWhitespace: true,
    },
    result.environments.map((link) => [
      link.environmentId,
      link.origin,
      new Date(link.linkedAt).toISOString(),
    ]),
  );
}

export function registerThreadEnvironmentCommands(
  parent: Command,
  getUrl: () => string,
): void {
  const env = parent
    .command("env")
    .description(
      "List, attach and detach the environments a thread works in besides the one it runs in",
    );

  env
    .command("list [id]")
    .description(
      "List the environments a thread made or attached, ready ones first",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string | undefined, opts: ThreadEnvironmentOptions) => {
        const threadId = requireThreadIdOrSelf(id, opts);
        const result = await createCliBbSdk(
          getUrl(),
        ).threads.experimental_environments.list({ threadId });
        if (outputJson(opts, result)) return;
        printLinks(result);
      }),
    );

  env
    .command("attach <environmentId> [id]")
    .description(
      "Attach an environment to a thread: the thread shows it and keeps it from automatic cleanup",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          environmentId: string,
          id: string | undefined,
          opts: ThreadEnvironmentOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.experimental_environments.attach({
            threadId,
            environmentId,
          });
          if (outputJson(opts, result)) return;
          console.log(
            `Environment ${environmentId} attached to thread ${threadId}`,
          );
        },
      ),
    );

  env
    .command("detach <environmentId> [id]")
    .description(
      "Detach an environment from a thread; the environment itself is left alone",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          environmentId: string,
          id: string | undefined,
          opts: ThreadEnvironmentOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.experimental_environments.detach({
            threadId,
            environmentId,
          });
          if (outputJson(opts, result)) return;
          console.log(
            `Environment ${environmentId} detached from thread ${threadId}`,
          );
        },
      ),
    );
}
