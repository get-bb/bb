import { definePlugin } from "@get-bb/plugin-sdk/next";
import { composerRenderer } from "@get-bb/plugin-sdk/next/app";
import { experimental_useComposerRenderer as useComposerRenderer } from "@get-bb/plugin-sdk/app";
import { PromptBoxInternal } from "./src/PromptBoxInternal";
import "./src/composer.css";

function Composer() {
  const { input } = useComposerRenderer();
  return <PromptBoxInternal {...input} />;
}

export default definePlugin({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(composerRenderer, {
      id: "composer",
      title: "Composer",
      description:
        "bb's composer: rich text, @-mentions, slash commands, voice and attachments.",
      component: Composer,
    });
  },
});
