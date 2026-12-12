import { defineComponent } from "@get-bb/plugin-sdk/next";
import { piProviderDeclaration } from "./src/declaration.js";

export default defineComponent({
  inject: ["providers"],
  apply(ctx) {
    ctx.providers.register(piProviderDeclaration());
  },
});
