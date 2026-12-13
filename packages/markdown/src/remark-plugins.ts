import remarkBreaks from "remark-breaks";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import { remarkHeadingIds } from "./heading-ids.js";
import { remarkInlineDollarMath } from "./inline-dollar-math.js";
import { remarkPromptMentions } from "./prompt-mentions.js";
import { remarkThreadMentions } from "./thread-mentions.js";

export interface MarkdownRemarkPluginOptions {
  breaks: boolean;
  directives: boolean;
  headingIds: boolean;
  promptMentions: boolean;
  sectionMentions: boolean;
  threadMentions: boolean;
}

const markdownRemarkPluginLists = new Map<string, PluggableList>();

export function markdownRemarkPlugins({
  breaks,
  directives,
  headingIds,
  promptMentions,
  sectionMentions,
  threadMentions,
}: MarkdownRemarkPluginOptions): PluggableList {
  const key = [
    breaks,
    headingIds,
    directives,
    promptMentions,
    sectionMentions,
    threadMentions,
  ].join();
  const cached = markdownRemarkPluginLists.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const plugins: PluggableList = [
    [remarkGfm, { singleTilde: false }],
    [remarkMath, { singleDollarTextMath: false }],
    remarkInlineDollarMath,
  ];
  if (headingIds) {
    plugins.push(remarkHeadingIds);
  }
  if (breaks) {
    plugins.push(remarkBreaks);
  }
  if (threadMentions) {
    plugins.push([remarkThreadMentions, { sectionMentions }]);
  }
  if (promptMentions) {
    plugins.push(remarkPromptMentions);
  }
  if (directives) {
    plugins.push(remarkDirective);
  }
  markdownRemarkPluginLists.set(key, plugins);
  return plugins;
}
