import { definePlugin } from "@get-bb/plugin/server";
import { Skills } from "@get-bb/plugin/skills";

export default definePlugin({
  inject: [Skills],
  apply(ctx) {
    const observe: unknown = Reflect.get(globalThis, "__bbTestSkills");
    if (typeof observe !== "function") throw Error("Missing skills observer");
    ctx.effect(() => {
      observe(ctx.skills);
    });
  },
});
