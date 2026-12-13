import { describe, expect, it } from "vitest";
import type {
  PastedMention,
  ThreadLinkParser,
} from "./pasted-mention-candidates";
import { findPastedMentions } from "./pasted-mentions";

const origin = "https://bb.test";
const threadId = "thr_86mb5jjzi9";
const projectId = "proj_khiw2za95v";
const personalProjectId = "proj_personal";
const projectLink = `${origin}/projects/${projectId}/threads/${threadId}`;
const projectlessLink = `${origin}/threads/thr_dcwivn5n8w/`;
const links = new Map([
  [projectLink, { threadId, projectId }],
  [
    projectlessLink,
    { threadId: "thr_dcwivn5n8w", projectId: personalProjectId },
  ],
]);
const parseLink: ThreadLinkParser = (url) => links.get(url) ?? null;
const sectionId = "sec_k2m3n4p5q6";

function threadLink(
  from: number,
  text: string,
  target: { threadId: string; projectId: string },
): PastedMention {
  return {
    trigger: null,
    from,
    to: from + text.length,
    text,
    target: { kind: "threadLink", ...target },
  };
}

function tokens(text: string) {
  return findPastedMentions({ text, parseLink }).map(
    ({ from, to, text: token, target, trigger }) => {
      expect(text.slice(from, to)).toBe(token);
      return { token, target, trigger };
    },
  );
}

describe("findPastedMentions", () => {
  it("keeps source offsets, punctuation, and repeated occurrences in mixed prose", () => {
    const text =
      `🧭 Use (**${projectLink}**), then ${projectlessLink}!\r\n` +
      `Keep https://example.com/threads/${threadId} and '${projectLink}'.`;
    const secondFrom = text.indexOf(projectlessLink);
    const repeatedFrom = text.lastIndexOf(projectLink);

    expect(findPastedMentions({ text, parseLink })).toEqual([
      threadLink(10, projectLink, { threadId, projectId }),
      threadLink(secondFrom, projectlessLink, {
        threadId: "thr_dcwivn5n8w",
        projectId: personalProjectId,
      }),
      threadLink(repeatedFrom, projectLink, { threadId, projectId }),
    ]);
  });

  it.each([
    ["inline code", `Keep \`${projectLink}\` literal.`],
    ["nested backticks", `\`\`code \` ${projectLink}\`\``],
    ["fenced code", `~~~text\n${projectLink}\n~~~`],
    ["unclosed fence", `\`\`\`text\n${projectLink}`],
    ["indented code", `    ${projectLink}`],
    ["blockquote", `> ${projectLink}`],
    ["lazy quote continuation", `> quoted\n${projectLink}`],
    ["Markdown link", `[${projectLink}](${projectlessLink})`],
    ["autolink", `<${projectLink}>`],
    [
      "reference link and definition",
      `[${projectLink}][context]\n\n[context]: ${projectlessLink}`,
    ],
    ["HTML anchor", `<a href="${projectLink}">Thread context</a>`],
  ])("preserves %s while recognizing adjacent prose", (_name, literal) => {
    const text = `${projectlessLink}\n\n${literal}`;

    expect(findPastedMentions({ text, parseLink })).toEqual([
      threadLink(0, projectlessLink, {
        threadId: "thr_dcwivn5n8w",
        projectId: personalProjectId,
      }),
    ]);
  });

  it("asks bb about whole URL tokens only", () => {
    const text = [
      `x${projectLink}`,
      `ftp:${projectLink}`,
      `${projectLink}x`,
      `${projectLink}?view=detail`,
    ].join("\n\n");

    expect(findPastedMentions({ text, parseLink })).toEqual([]);
  });

  it("finds each bb mention form in prose with its trigger and exact span", () => {
    expect(
      tokens(
        [
          `Ask @thread:${threadId}, @thread:${threadId}#msg=12 and @thr_dcwivn5n8w#msg=0.`,
          `Raw ${threadId} (thr_dcwivn5n8w).`,
          `Projects @project:${projectId} and @proj_personal, section @section:${sectionId}!`,
        ].join("\n"),
      ),
    ).toEqual([
      {
        token: `@thread:${threadId}`,
        target: { kind: "thread", threadId },
        trigger: "@",
      },
      {
        token: `@thread:${threadId}#msg=12`,
        target: { kind: "thread", threadId },
        trigger: "@",
      },
      {
        token: "@thr_dcwivn5n8w#msg=0",
        target: { kind: "thread", threadId: "thr_dcwivn5n8w" },
        trigger: "@",
      },
      {
        token: threadId,
        target: { kind: "thread", threadId },
        trigger: null,
      },
      {
        token: "thr_dcwivn5n8w",
        target: { kind: "thread", threadId: "thr_dcwivn5n8w" },
        trigger: null,
      },
      {
        token: `@project:${projectId}`,
        target: { kind: "project", projectId },
        trigger: "@",
      },
      {
        token: "@proj_personal",
        target: { kind: "project", projectId: personalProjectId },
        trigger: "@",
      },
      {
        token: `@section:${sectionId}`,
        target: { kind: "section", sectionId },
        trigger: "@",
      },
    ]);
  });

  it.each([
    [
      "inline code",
      `Keep \`@thread:${threadId}\` and \`${threadId}\` literal.`,
    ],
    [
      "code fence",
      `\`\`\`\n@project:${projectId}\n@section:${sectionId}\n\`\`\``,
    ],
    ["indented code", `    @thread:${threadId}`],
    ["blockquote", `> @thread:${threadId}`],
    ["email", `mail me@thr_dcwivn5n8w.dev or a@proj_khiw2za95v.com`],
    [
      "glued word",
      `user@thread:${threadId} x${threadId} and @section:${sectionId}x`,
    ],
    ["path", `/tmp/${threadId}/out and C:\\bb\\${threadId}`],
    [
      "link label",
      `[@thread:${threadId}](https://example.com) and [${threadId}](https://e.com)`,
    ],
    ["bare URL", `https://example.com/@thread:${threadId}`],
    ["package names", "npm i @types/node @thread @project:app @section:work"],
    ["malformed ids", `@project:proj_1 @section:sec_1 @proj_khiw2za95v_x`],
  ])("leaves mentions in %s as text", (_name, literal) => {
    expect(tokens(`${literal}\n\nThen @project:${projectId}`)).toEqual([
      {
        token: `@project:${projectId}`,
        target: { kind: "project", projectId },
        trigger: "@",
      },
    ]);
  });

  it("returns thread URLs and mention text together in document order", () => {
    const text = `See ${projectLink} and @thread:thr_dcwivn5n8w then ${projectlessLink}`;

    expect(tokens(text).map(({ token }) => token)).toEqual([
      projectLink,
      "@thread:thr_dcwivn5n8w",
      projectlessLink,
    ]);
  });
});
