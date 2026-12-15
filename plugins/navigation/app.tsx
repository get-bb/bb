import { definePlugin } from "@get-bb/plugin-sdk/next";
import { sidebarNavigation } from "@get-bb/plugin-sdk/next/app";
import { Rail, RailNewThreadButton } from "./app/Rail.js";
import { TopList } from "./app/TopList.js";

export default definePlugin({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(sidebarNavigation, {
      id: "rail",
      title: "Rail",
      description: "Icons on the left edge",
      placement: "rail",
      component: Rail,
      headerComponent: RailNewThreadButton,
    });
    ctx.slots.register(sidebarNavigation, {
      id: "top-list",
      title: "Top list",
      description: "Labeled rows above the thread list",
      placement: "list",
      component: TopList,
    });
  },
});
