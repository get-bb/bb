import {
  Ui,
  Shell,
  ThreadsView,
  ComposerView,
  Composer as ComposerService,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { PromptBoxInternal } from "./src/PromptBoxInternal";
import "./src/composer.css";

function Composer() {
  const { input } = ComposerView.useBox();
  return <PromptBoxInternal {...input} />;
}

export default definePlugin({
  inject: [Ui, Shell, ComposerView, ThreadsView, ComposerService],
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
