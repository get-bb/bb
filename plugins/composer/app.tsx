import { Composer as ComposerService } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { useComposerRenderer } from "@get-bb/plugin/experimental-ui";
import { PromptBoxInternal } from "./src/PromptBoxInternal";
import "./src/composer.css";

function Composer() {
  const { input } = useComposerRenderer();
  return <PromptBoxInternal {...input} />;
}

export default definePlugin({
  inject: [ComposerService],
  apply(ctx) {
    ctx.composer.renderer.add({
      id: "composer",
      title: "Composer",
      description:
        "bb's composer: rich text, @-mentions, slash commands, voice and attachments.",
      component: Composer,
    });
  },
});
