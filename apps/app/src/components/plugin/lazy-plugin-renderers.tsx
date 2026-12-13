import {
  useDiffRendererLoad,
  useSourceCodeRendererLoad,
} from "@/components/code/useCodeRendererLoad";
import type {
  DiffProps,
  MarkdownProps,
  SourceCodeProps,
} from "@get-bb/plugin-sdk";
import { cn } from "@bb/shared-ui/lib/utils";
import { defineSplit } from "@/lib/define-split";
import { SourceLoadingSkeleton } from "@/components/code/code-loading-skeletons";
import { DiffLoadingSkeleton } from "@bb/shared-ui/diff-loading-skeleton";

export const LazyPluginMarkdown = defineSplit<MarkdownProps>({
  id: "plugin-markdown",
  tier: "preload",
  load: () =>
    import("./PluginMarkdown").then((module) => module.PluginMarkdown),
  loading: ({ className, content }) => (
    <div className={cn("text-sm leading-relaxed", className)} aria-busy="true">
      {content.trim() ? "\u00a0" : null}
    </div>
  ),
});

const PluginDiffSplit = defineSplit<DiffProps>({
  id: "plugin-diff",
  tier: "preload",
  load: () => import("./PluginDiff").then((module) => module.PluginDiff),
  loading: () => <DiffLoadingSkeleton />,
});

const PluginSourceCodeSplit = defineSplit<SourceCodeProps>({
  id: "plugin-source-code",
  tier: "preload",
  load: () =>
    import("./PluginSourceCode").then((module) => module.PluginSourceCode),
  loading: () => <SourceLoadingSkeleton />,
});

export const LazyPluginDiff = Object.assign(function LazyPluginDiff(
  props: DiffProps,
) {
  useDiffRendererLoad();
  return <PluginDiffSplit {...props} />;
}, PluginDiffSplit);

export const LazyPluginSourceCode = Object.assign(function LazyPluginSourceCode(
  props: SourceCodeProps,
) {
  useSourceCodeRendererLoad();
  return <PluginSourceCodeSplit {...props} />;
}, PluginSourceCodeSplit);
