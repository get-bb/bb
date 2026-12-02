import ReactMarkdown, { type Options } from "react-markdown";
import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import { Skeleton } from "@bb/shared-ui/skeleton";
import type { MarkdownHtmlSupport } from "./markdown-html";

let loadedMarkdownHtmlSupport: MarkdownHtmlSupport | null = null;

export function markdownHtmlSupport(): MarkdownHtmlSupport | null {
  return loadedMarkdownHtmlSupport;
}

export const LazyMarkdownHtml = defineSplit<Options>({
  id: "markdown-html",
  tier: "intent",
  load: () =>
    import("./markdown-html").then((module) => {
      loadedMarkdownHtmlSupport = module.MARKDOWN_HTML_SUPPORT;
      return module.MarkdownHtml;
    }),
  loading: (props) => (
    <>
      <ReactMarkdown {...props} skipHtml />
      <Skeleton className="h-4 w-32" aria-label="Loading embedded HTML" />
    </>
  ),
  error: ({ retry, ...props }) => (
    <>
      <ReactMarkdown {...props} skipHtml />
      <SplitLoadFailure retry={retry} />
    </>
  ),
});
