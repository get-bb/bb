import { hostname } from "node:os";
import { Background, Cli, Storage } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { AccountService } from "./account.js";
import {
  isAllowedBaseUrl,
  resolveDefaultBaseUrl,
  type BaseUrlAllowed,
} from "./base-url.js";
import { registerAccountCli } from "./cli.js";
import { Account, AccountSetup } from "./contract.js";
import {
  DEFAULT_LINK_POLL_TIMING,
  LinkLogins,
  type LinkPollTiming,
} from "./login.js";
import { accountImplementation, accountSetupImplementation } from "./rpc.js";
import { createKvAccountStore } from "./store.js";

const CLIENT_NAME_MAX_LENGTH = 100;

function clientName(): string {
  const name = hostname().trim().slice(0, CLIENT_NAME_MAX_LENGTH);
  return name.length > 0 ? name : "bb";
}

export interface BbAccountPluginOptions {
  timing: LinkPollTiming;
  allowedBaseUrl: BaseUrlAllowed;
}

export function createBbAccountPlugin(
  options: BbAccountPluginOptions = {
    timing: DEFAULT_LINK_POLL_TIMING,
    allowedBaseUrl: (origin) => isAllowedBaseUrl(origin, process.env),
  },
) {
  return definePlugin({
    inject: [Background, Cli, Storage],
    provides: [Account, AccountSetup],
    async apply(ctx) {
      const baseUrls = {
        defaultBaseUrl: resolveDefaultBaseUrl(process.env),
        allowed: options.allowedBaseUrl,
      };
      const publish = () => {
        void setup.emit("changed", {
          status: account.status(),
          login: logins.view(null),
        });
      };
      const account = new AccountService({
        store: createKvAccountStore(ctx.storage.kv),
        log: ctx.log,
        onChange: publish,
      });
      await account.load();
      const logins = new LinkLogins({
        account,
        clientName: clientName(),
        log: ctx.log,
        timing: options.timing,
        onChange: publish,
      });

      ctx.provide(Account, accountImplementation(account));
      const setup = ctx.provide(
        AccountSetup,
        accountSetupImplementation({ account, logins, baseUrls }),
      );
      registerAccountCli({ cli: ctx.cli, account, logins, baseUrls });

      ctx.background.service("profile-refresh", ({ signal }) =>
        account.runProfileRefresh(signal),
      );

      ctx.effect(() => () => {
        logins.dispose();
        account.dispose();
      });
    },
  });
}
