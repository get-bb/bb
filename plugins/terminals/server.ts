import {
  Background,
  Environments,
  Hosts,
  Storage,
  Terminals,
  Threads,
} from "@get-bb/plugin";
import { TerminalShells } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { createTerminalList } from "./list.js";
import { createTerminalStore, migrations } from "./store.js";

const KEEP_EXITED_MS = 7 * 24 * 60 * 60_000;

export default definePlugin({
  inject: [Background, Environments, Hosts, Storage, TerminalShells, Threads],
  provides: [Terminals],
  apply(ctx) {
    const db = ctx.storage.sqlite();
    ctx.storage.migrate(db, migrations);
    const store = createTerminalStore(db);
    store.import((since) => ctx.terminalShells.earlier(since));

    const { api, keeper } = createTerminalList({
      store,
      shells: ctx.terminalShells,
      log: ctx.log,
      signal: ctx.signal,
      typed: (terminal) => void provided.emit("typed", { terminal }),
    });
    const provided = ctx.provide(Terminals, api);
    ctx.terminalShells.keep(keeper);

    ctx.on("threads/deleted", ({ thread }) =>
      store.forget({ threadId: thread.id }),
    );
    ctx.on("environments/removed", ({ removal: { environmentId } }) =>
      store.forget({ environmentId }),
    );
    ctx.on("hosts/deleted", ({ host }) => store.forget({ hostId: host.id }));
    ctx.background.schedule("forget-old-terminals", "17 * * * *", () => {
      store.prune(Date.now() - KEEP_EXITED_MS);
    });
  },
});
