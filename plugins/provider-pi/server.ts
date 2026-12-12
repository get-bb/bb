import { definePlugin, providers } from "@get-bb/plugin-sdk/next";
import { piProviderDeclaration } from "./src/declaration.js";

export default definePlugin({
  inject: { providers },
  apply(ctx) {
    ctx.providers.register(piProviderDeclaration());
  },
});
