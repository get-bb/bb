import remarkBreaks from "remark-breaks";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import { remarkFilePaths } from "./file-paths.js";
import { remarkHeadingIds } from "./heading-ids.js";
import { remarkInlineDollarMath } from "./inline-dollar-math.js";
import { remarkPromptMentions } from "./prompt-mentions.js";
import { remarkThreadMentions } from "./thread-mentions.js";

export interface MarkdownRemarkPluginOptions {
  breaks: boolean;
  directives: boolean;
  filePaths: boolean;
  headingIds: boolean;
  promptMentions: boolean;
  threadMentions: boolean;
}

const markdownRemarkPluginLists = new Map<string, PluggableList>();

export function markdownRemarkPlugins({
  breaks,
  directives,
  filePaths,
  headingIds,
  promptMentions,
  threadMentions,
}: MarkdownRemarkPluginOptions): PluggableList {
  const key = [
    breaks,
    headingIds,
    directives,
    promptMentions,
    threadMentions,
    filePaths,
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
    plugins.push(remarkThreadMentions);
  }
  if (promptMentions) {
    plugins.push(remarkPromptMentions);
  }
  if (directives) {
    plugins.push(remarkDirective);
  }
  if (filePaths) {
    plugins.push(remarkFilePaths);
  }
  markdownRemarkPluginLists.set(key, plugins);
  return plugins;
}
