import { Providers } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { piProviderDeclaration } from "./src/declaration.js";

export default definePlugin({
  inject: [Providers],
  apply(ctx) {
    ctx.providers.register(piProviderDeclaration());
  },
});
