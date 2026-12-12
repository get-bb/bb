import type { ExperimentalComposerThreadLinkTarget } from "@get-bb/plugin-sdk/app";

export type ThreadLinkParser = (
  url: string,
) => ExperimentalComposerThreadLinkTarget | null;

export interface PastedThreadLink extends ExperimentalComposerThreadLinkTarget {
  from: number;
  to: number;
  text: string;
}

export function pastedThreadLinkAt({
  text,
  from,
  to,
  parseLink,
  allowMarkdownSuffix,
}: {
  text: string;
  from: number;
  to: number;
  parseLink: ThreadLinkParser;
  allowMarkdownSuffix: boolean;
}): PastedThreadLink | null {
  const previous = text[from - 1];
  if (
    previous !== undefined &&
    /[\p{Letter}\p{Number}_/@\\=+%:.-]/u.test(previous)
  ) {
    return null;
  }
  const value = text
    .slice(from, to)
    .replace(
      allowMarkdownSuffix
        ? /[.,;:!)\]}*_~’”…。，！；：？]+$/u
        : /[.,;:!)\]}’”…。，！；：？]+$/u,
      "",
    );
  const identity = parseLink(value);
  return identity === null
    ? null
    : {
        from,
        to: from + value.length,
        text: value,
        threadId: identity.threadId,
        projectId: identity.projectId,
      };
}

export function findPastedThreadLinkCandidates({
  text,
  parseLink,
  offset = 0,
  allowMarkdownSuffix = true,
}: {
  text: string;
  parseLink: ThreadLinkParser;
  offset?: number;
  allowMarkdownSuffix?: boolean;
}): PastedThreadLink[] {
  const links: PastedThreadLink[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) {
    const link = pastedThreadLinkAt({
      text,
      from: match.index,
      to: match.index + match[0].length,
      parseLink,
      allowMarkdownSuffix,
    });
    if (link !== null) {
      links.push({
        ...link,
        from: offset + link.from,
        to: offset + link.to,
      });
    }
  }
  return links;
}
