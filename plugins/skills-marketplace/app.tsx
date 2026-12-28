import { Composer, Hosts, Navigate, System } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { Skills } from "@get-bb/plugin/experimental";
import { lazy } from "@get-bb/plugin/experimental-ui";
import { SkillsView } from "bb-plugin-bb--skills/contract";

const Marketplace = lazy(() => import("./Marketplace"));

export default definePlugin({
  inject: [Composer, Hosts, Navigate, Skills, SkillsView, System],
  apply(ctx) {
    ctx.bbSkillsView.browse.add({ id: "skills-sh", component: Marketplace });
  },
});
