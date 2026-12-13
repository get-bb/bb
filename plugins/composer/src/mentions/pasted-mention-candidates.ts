import type { ExperimentalComposerThreadLinkTarget } from "@get-bb/plugin-sdk/app";

export type ThreadLinkParser = (
  url: string,
) => ExperimentalComposerThreadLinkTarget | null;

export interface PastedSpan {
  from: number;
  to: number;
  text: string;
}

export type PastedMentionTarget =
  | ({ kind: "threadLink" } & ExperimentalComposerThreadLinkTarget)
  | { kind: "thread"; threadId: string }
  | { kind: "project"; projectId: string }
  | { kind: "section"; sectionId: string };

export interface PastedMention extends PastedSpan {
  trigger: "@" | null;
  target: PastedMentionTarget;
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
}): PastedMention | null {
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
        trigger: null,
        from,
        to: from + value.length,
        text: value,
        target: {
          kind: "threadLink",
          threadId: identity.threadId,
          projectId: identity.projectId,
        },
      };
}

export function findPastedMentionCandidates({
  text,
  parseLink,
}: {
  text: string;
  parseLink: ThreadLinkParser;
}): PastedSpan[] {
  const candidates: PastedSpan[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/giu)) {
    const link = pastedThreadLinkAt({
      text,
      from: match.index,
      to: match.index + match[0].length,
      parseLink,
      allowMarkdownSuffix: true,
    });
    if (link !== null) candidates.push(link);
  }
  if (text.includes("@") || text.includes("thr_")) {
    for (const word of text.matchAll(/\S+/gu)) {
      if (word[0].includes("@") || word[0].includes("thr_"))
        candidates.push({
          from: word.index,
          to: word.index + word[0].length,
          text: word[0],
        });
    }
  }
  return candidates.sort((left, right) => left.from - right.from);
}
