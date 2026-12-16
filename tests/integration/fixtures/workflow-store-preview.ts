import { definePlugin } from "@get-bb/plugin-sdk/next";
import { migrations } from "../../../plugins/workflows/src/data.js";
import { observeStore } from "./workflow-store.js";

export default definePlugin({
  inject: ["storage"],
  apply(ctx) {
    const db = ctx.storage.database();
    ctx.storage.migrate(db, migrations);
    observeStore(db);
  },
});
