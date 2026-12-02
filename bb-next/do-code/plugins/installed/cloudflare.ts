import { dynamicWorkerIsolate, type WorkerLoader } from "@do-code/isolate/cloudflare"
import { definePlugin } from "@do-code/plugin"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { installed, isolatedProvider } from "./contract.ts"

/** What a call to an installed plugin is answered where the Worker has no Worker Loader. */
export const NO_WORKER_LOADER =
  "Installed plugins cannot run on this deployment, because the Worker Loader binding (`LOADER`) is missing from its configuration."

/**
 * Where installed plugins run on Cloudflare: a Dynamic Worker per plugin per workspace, with
 * no bindings and no network of its own. It needs the Worker Loader binding, named `LOADER`.
 * Without it a plugin is still loaded for what its manifest says, its tools among them, and
 * every call of its code fails at once with the reason: a tool that was installed is not
 * answered as one that does not exist, and nothing waits for an isolate that cannot be made.
 *
 * Either way it states that a plugin's code is held apart from the Worker (`isolatedProvider`),
 * which is what lets an agent install what it wrote for its thread's owner without asking.
 */
export const cloudflareInstalledPlugin = definePlugin({
  manifest: {
    id: "installed-cloudflare",
    name: "Installed plugins in isolates",
    description: "Runs each installed plugin in an isolate of its own.",
    requires: ["installed"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const loader = (bb.env as unknown as { LOADER?: WorkerLoader }).LOADER
    if (loader === undefined) {
      // Nothing is run at all, so nothing is run in the Worker itself: this too is isolated.
      bb.add(
        installed.isolate,
        isolatedProvider(() => ({
          invoke: () => Promise.reject(new Error(NO_WORKER_LOADER)),
        })),
      )
      return
    }
    bb.add(
      installed.isolate,
      isolatedProvider((options) => dynamicWorkerIsolate(loader, options)),
    )
  },
})
