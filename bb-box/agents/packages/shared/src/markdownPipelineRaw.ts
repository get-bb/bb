import rehypeRaw from "rehype-raw";
import type { PluggableList } from "unified";
import {
  CHAT_MARKDOWN_REHYPE_PLUGINS_AFTER_RAW,
  CHAT_MARKDOWN_REHYPE_PLUGINS_BEFORE_RAW,
} from "./markdownPipeline.ts";

export { rehypeRaw };

export const CHAT_MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  ...CHAT_MARKDOWN_REHYPE_PLUGINS_BEFORE_RAW,
  rehypeRaw,
  ...CHAT_MARKDOWN_REHYPE_PLUGINS_AFTER_RAW,
];
