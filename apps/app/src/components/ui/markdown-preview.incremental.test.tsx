// @vitest-environment jsdom

import { LazyMarkdownHtml } from "./lazy-markdown-html";

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { PluginMessageDirectiveProps } from "@get-bb/plugin-sdk";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  TestQueryClientProvider,
  createQueryClientTestHarness,
} from "@/test/queryClientTestHarness";
import { RouteNavigationProvider } from "./app-route-anchor";
import type { MarkdownLinkRouting } from "./markdown-link-routing";
import { buildThreadHostFileContentUrl } from "@/lib/file-content-urls";
import {
  buildMessageDirectiveRegistry,
  MESSAGE_DIRECTIVE_MOUNT_LIMIT,
} from "./markdown-message-directives";
import { MarkdownPreview } from "./markdown-preview";

await LazyMarkdownHtml.preload();
await import("./markdown-katex.js");

vi.mock("@/lib/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sdk")>();
  return {
    ...actual,
    sdk: {
      ...actual.sdk,
      threads: {
        ...actual.sdk.threads,
        get: vi.fn(() => new Promise(() => {})),
        resolveMentions: vi.fn(() => new Promise(() => {})),
      },
    },
  };
});

vi.mock("./markdown-mermaid-loader.js", () => ({
  loadMermaid: () => new Promise(() => {}),
}));

const LEGS = ["incremental", "legacy"] as const;
type PreviewLeg = (typeof LEGS)[number];

interface DirectiveCounts {
  attributeEffects: number;
  mounts: number;
  renders: number;
}

const counts: Record<PreviewLeg, DirectiveCounts> = {
  incremental: { attributeEffects: 0, mounts: 0, renders: 0 },
  legacy: { attributeEffects: 0, mounts: 0, renders: 0 },
};

function countingDirective(leg: PreviewLeg) {
  return function InlineVis({
    attributes,
    source,
  }: PluginMessageDirectiveProps) {
    counts[leg].renders += 1;
    useEffect(() => {
      counts[leg].mounts += 1;
    }, []);
    useEffect(() => {
      counts[leg].attributeEffects += 1;
    }, [attributes]);
    return (
      <div data-testid="inline-vis" data-file={attributes.file ?? ""}>
        {source}
      </div>
    );
  };
}

function legMessageDirectives(leg: PreviewLeg) {
  return {
    registry: buildMessageDirectiveRegistry(
      [
        {
          id: "inline-vis",
          pluginId: "demo",
          generation: 1,
          component: countingDirective(leg),
        },
      ],
      {
        unclaimed: "literal",
        picks: {},
        boot: { bbPluginIds: new Set(), settledOnce: true },
      },
    ),
    message: {
      id: "msg_stream",
      threadId: "thr_stream",
      turnId: "turn_stream",
      projectId: null,
    },
    openWorkspaceFile: null,
  };
}

const messageDirectives = {
  incremental: legMessageDirectives("incremental"),
  legacy: legMessageDirectives("legacy"),
};

const WORKSPACE_PATHS = { baseDir: "/workspace", rootPath: "/workspace" };
const linkRouting: MarkdownLinkRouting = {
  localFile: {
    hostId: null,
    absoluteLinks: { kind: "trusted-host" },
    onOpenLink: () => true,
    relativeLinks: WORKSPACE_PATHS,
  },
  localImage: {
    absolutePaths: { kind: "trusted-host" },
    relativePaths: WORKSPACE_PATHS,
    resolveSrc: ({ path }) => buildThreadHostFileContentUrl("thr_stream", path),
  },
};

const threadMentions = { mentions: [], preserveSoftBreaks: false };
const sectionNamesById = new Map<string, string>();
const projectNamesById = new Map<string, string>();
const mentionedThread = makeThreadListEntry({
  id: "thr_mentioned",
  title: "Related thread",
});
const threadById = new Map([[mentionedThread.id, mentionedThread]]);
const rawThreadId = "thr_dcwivn5n8w";

interface PreviewTreeArgs {
  allowHtml?: boolean;
  content: string;
  leg: PreviewLeg;
  wrapper: (props: { children: ReactNode }) => ReactNode;
}

function PreviewTree({
  content,
  leg,
  wrapper: Wrapper,
  allowHtml = false,
}: PreviewTreeArgs) {
  return (
    <Wrapper>
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTitleMentionResourcesProvider
            sectionNamesById={sectionNamesById}
            projectNamesById={projectNamesById}
            threadById={threadById}
          >
            <MarkdownPreview
              content={content}
              allowHtml={allowHtml}
              incrementalBlocks={leg === "incremental"}
              linkRouting={linkRouting}
              messageDirectives={messageDirectives[leg]}
              threadMentions={threadMentions}
            />
          </ThreadTitleMentionResourcesProvider>
        </RouteNavigationProvider>
      </MemoryRouter>
    </Wrapper>
  );
}

function mutationSignature(record: MutationRecord): string {
  return [
    record.type,
    record.attributeName ?? "",
    record.target.nodeName,
    record.addedNodes.length,
    record.removedNodes.length,
  ].join(":");
}

const RADIX_GENERATED_ID_PATTERN = /^radix-_r_[a-z0-9]+_$/iu;

function normalizeGeneratedRadixIds(html: string): string {
  const normalizedIds = new Map<string, string>();
  return html.replace(
    /\b(id|aria-controls|aria-describedby|aria-labelledby)="([^"]*)"/gu,
    (attributeWithValue, attribute: string, value: string) => {
      const normalizedValue = value
        .split(/\s+/u)
        .map((token) => {
          if (!RADIX_GENERATED_ID_PATTERN.test(token)) return token;
          let normalized = normalizedIds.get(token);
          if (normalized === undefined) {
            normalized = `radix-generated-${normalizedIds.size}`;
            normalizedIds.set(token, normalized);
          }
          return normalized;
        })
        .join(" ");
      return `${attribute}="${normalizedValue}"`;
    },
  );
}

function createDifferentialLegs(initialContent = "") {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  const views = {
    incremental: render(
      <PreviewTree
        content={initialContent}
        leg="incremental"
        wrapper={wrapper}
      />,
    ),
    legacy: render(
      <PreviewTree content={initialContent} leg="legacy" wrapper={wrapper} />,
    ),
  };
  const observers = {
    incremental: new MutationObserver(() => {}),
    legacy: new MutationObserver(() => {}),
  };
  for (const leg of LEGS) {
    observers[leg].observe(views[leg].container, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
  }
  return {
    incremental: views.incremental.container,
    queryClient,
    update(content: string) {
      for (const leg of LEGS) {
        views[leg].rerender(
          <PreviewTree content={content} leg={leg} wrapper={wrapper} />,
        );
      }
      expect(
        normalizeGeneratedRadixIds(views.incremental.container.innerHTML),
        JSON.stringify(content),
      ).toBe(normalizeGeneratedRadixIds(views.legacy.container.innerHTML));
      observers.legacy.takeRecords();
      return { incrementalRecords: observers.incremental.takeRecords() };
    },
  };
}

function lineSteps(document: string): string[] {
  const steps: string[] = [];
  let lineStart = 0;
  while (lineStart < document.length) {
    const newline = document.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? document.length : newline + 1;
    const middle = lineStart + Math.floor((lineEnd - lineStart) / 2);
    if (middle > lineStart) {
      steps.push(document.slice(0, middle));
    }
    steps.push(document.slice(0, lineEnd));
    lineStart = lineEnd;
  }
  return steps;
}

const CURATED_DOCUMENTS: ReadonlyArray<readonly [string, string]> = [
  [
    "lists",
    "- a\nlazy\n\n- b\n\n\n- c\n\n  continued\n\n1. Step\n\n   ```bash\n   run\n\n   more\n   ```\n\n2. Next\n\nAfter.",
  ],
  [
    "code and html flow",
    "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n<pre>\nline\n\nmore\n</pre>\n\n<!-- note\n\nstill -->\n\n    indented\n\n> - quoted\n\nDone.",
  ],
  [
    "math, mermaid, and tables",
    "Before the formula.\n\n$$T_{a}\n\\approx73$$\n\n## After\n\n```mermaid\ngraph TD\nA-->B\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nRun `echo $$` now.\n\n$$\n\nAfter the stray line.",
  ],
  [
    "directives, mentions, and links",
    'Intro.\n\n::inline-vis{file="a.html"}\n\n> quoted **bold**\n\nSee thr_mentioned and @thread:thr_mentioned.\n\n[My file](</workspace/My File.ts:12>) and ![img](/workspace/a.png)\n\n:::note\nbox\n\n::inline-vis{file="b.html"}\n:::\n\nTail.',
  ],
  [
    "glued directives and attribute formatting",
    'Intro.\n\n::inline-vis{file="my*report*.html"}Next **bold** [docs].\n::inline-vis{file="second.html"}\n\n> ::inline-vis{file="quote.html"}Quoted *tail*.\n\n\\::inline-vis{file="literal.html"}Literal.\n\n[docs]: https://example.com\n',
  ],
  [
    "frontmatter and late references",
    "---\ntitle: Plan\nowner: me\n---\n\nUse [the docs] and a note[^1].\n\nMiddle.\n\n[the docs]: https://example.com\n\n[^1]: The note.\n\nAfter.",
  ],
];

beforeAll(async () => {
  const view = render(<MarkdownPreview content={"$$\nx\n$$"} />, {
    wrapper: TestQueryClientProvider,
  });
  await waitFor(() =>
    expect(view.container.querySelector(".katex-display")).not.toBeNull(),
  );
  view.unmount();
});

beforeEach(() => {
  for (const leg of LEGS) {
    counts[leg] = { attributeEffects: 0, mounts: 0, renders: 0 };
  }
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MarkdownPreview incremental blocks", () => {
  it("preserves directives and thread mentions alongside sanitized HTML video", () => {
    const { container } = render(
      <PreviewTree
        allowHtml
        leg="legacy"
        wrapper={({ children }) => <div>{children}</div>}
        content={
          '<video src="https://example.com/clip.mp4" controls></video>\n\n::inline-vis{file="a.html"}\n\n@thread:thr_mentioned'
        }
      />,
      { wrapper: TestQueryClientProvider },
    );
    expect(container.querySelector("video")).not.toBeNull();
    expect(
      within(container).getByTestId("inline-vis").getAttribute("data-file"),
    ).toBe("a.html");
    expect(container.textContent).toContain("Related thread");
  });

  it("links the Mermaid copy trigger to its generated popup", async () => {
    const view = render(
      <PreviewTree
        leg="legacy"
        wrapper={({ children }) => <div>{children}</div>}
        content={"```mermaid\ngraph TD\nA-->B\n```"}
      />,
      { wrapper: TestQueryClientProvider },
    );
    const trigger = view.getByRole("button", { name: "Copy" });
    expect(trigger.id).toMatch(RADIX_GENERATED_ID_PATTERN);

    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await view.findByRole("menu");

    expect(menu.id).toMatch(RADIX_GENERATED_ID_PATTERN);
    expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(
      within(menu).getByRole("menuitem", { name: "Copy source" }),
    ).toBeTruthy();
  });

  it.each(CURATED_DOCUMENTS)(
    "renders the same DOM as a single document at every line step: %s",
    (_label, document) => {
      const legs = createDifferentialLegs();
      for (const step of lineSteps(document)) {
        legs.update(step);
      }
    },
    60_000,
  );

  it.each(["", "Next **bold** tail."])(
    "keeps settled code and directive DOM connected across advances and a late definition: %s",
    (tail) => {
      const initial =
        'Intro.\n\n```ts\nconst a = 1;\n```\n\n::inline-vis{file="a.html"}' +
        tail +
        "\n\nUse [docs].\n\n";
      const legs = createDifferentialLegs(initial);
      const line = legs.incremental.querySelector("pre code span.sh__line");
      const directive = within(legs.incremental).getByTestId("inline-vis");
      if (line === null) {
        throw new Error("Expected a highlighted settled code block");
      }

      const advanced = `${initial}More.\n\n`;
      legs.update(advanced);
      expect(line.isConnected).toBe(true);
      expect(directive.isConnected).toBe(true);

      legs.update(`${advanced}[docs]: https://example.com\n\n`);
      expect(
        within(legs.incremental)
          .getByRole("link", { name: "docs" })
          .getAttribute("href"),
      ).toBe("https://example.com");
      expect(line.isConnected).toBe(true);
      expect(directive.isConnected).toBe(true);
      expect(counts.incremental.mounts).toBe(1);
    },
  );

  it("mounts the first 32 of 34 directives across pieces like a single document", () => {
    const content = Array.from(
      { length: MESSAGE_DIRECTIVE_MOUNT_LIMIT + 2 },
      (_, index) =>
        `Paragraph ${index}.\n\n::inline-vis{file="f${index}.html"}`,
    ).join("\n\n");
    const legs = createDifferentialLegs();

    legs.update(content);

    const incremental = within(legs.incremental);
    expect(
      incremental
        .getAllByTestId("inline-vis")
        .map((node) => node.getAttribute("data-file")),
    ).toEqual(
      Array.from(
        { length: MESSAGE_DIRECTIVE_MOUNT_LIMIT },
        (_, index) => `f${index}.html`,
      ),
    );
    expect(incremental.getByText('::inline-vis{file="f33.html"}').tagName).toBe(
      "P",
    );
  });

  it("re-reads cached raw thread titles in settled pieces on every new body like a single document", async () => {
    const first = `Continue in ${rawThreadId} when ready.\n\nSee [${rawThreadId}](https://example.com/x) here.\n\n`;
    const legs = createDifferentialLegs(first);
    await act(async () => {
      legs.queryClient.setQueryData(
        threadQueryKey(rawThreadId),
        makeThreadResponse({
          id: rawThreadId,
          title: "Rebuild comments",
          titleFallback: "Rebuild comments",
        }),
      );
    });

    legs.update(`${first}Second paragraph.\n\n`);
    expect(legs.incremental.textContent).toContain(
      "Continue in Rebuild comments when ready.",
    );
    legs.update(`${first}Second paragraph.\n\nThird.`);
  });

  it("renders a settled plugin directive once while later content streams", () => {
    const first = 'Intro.\n\n::inline-vis{file="a.html"}\n\n';
    const legs = createDifferentialLegs(first);
    const steps = [
      `${first}Second paragraph.\n\n`,
      `${first}Second paragraph.\n\nThird paragraph.\n\n`,
      `${first}Second paragraph.\n\nThird paragraph.\n\nFourth.`,
    ];
    for (const step of steps) {
      legs.update(step);
      expect(counts.incremental).toEqual({
        attributeEffects: 1,
        mounts: 1,
        renders: 1,
      });
    }
  });

  it("keeps an open details element and settled paragraphs from the first render through the next token", () => {
    const { wrapper } = createQueryClientTestHarness();
    const body =
      "Intro paragraph.\n\n<details>\n<summary>More</summary>\n\nHidden **bold**.\n\n</details>\n\nStreaming";
    const view = render(
      <PreviewTree
        allowHtml
        content={body}
        leg="incremental"
        wrapper={wrapper}
      />,
    );
    const details = view.container.querySelector("details");
    const paragraphs = [...view.container.querySelectorAll("p")];
    expect(details).not.toBeNull();
    details!.open = true;
    view.rerender(
      <PreviewTree
        allowHtml
        content={`${body} tail`}
        leg="incremental"
        wrapper={wrapper}
      />,
    );
    expect(view.container.querySelector("details")).toBe(details);
    expect(details!.open).toBe(true);
    const nextParagraphs = [...view.container.querySelectorAll("p")];
    paragraphs.slice(0, -1).forEach((paragraph, index) => {
      expect(nextParagraphs[index]).toBe(paragraph);
    });
    expect([...view.container.querySelectorAll("p")].at(-1)?.textContent).toBe(
      "Streaming tail",
    );
  });

  it("only appends DOM for new blocks and never mutates settled blocks while content grows", () => {
    const blocks = [
      "# Plan\n\n",
      "See [the docs](https://example.com/docs) and [a file](</workspace/src/a.ts:12>).\n\n",
      "```ts\nconst a = 1;\n```\n\n",
      "| a | b |\n| - | - |\n| 1 | 2 |\n\n",
      '::inline-vis{file="a.html"}\n\n',
      "- one\n- two with `code`\n\n",
      `> Quoted ${rawThreadId} and @thread:thr_mentioned.\n\n`,
      "1. First\n2. Second\n\n",
      "Closing paragraph with **bold** and ![img](/workspace/a.png).",
    ];
    let body = blocks[0] ?? "";
    const legs = createDifferentialLegs(body);
    const root = legs.incremental.querySelector("[data-markdown-preview]");
    for (const block of blocks.slice(1)) {
      const settledNodes = [...(root?.childNodes ?? [])];
      body += block;
      const { incrementalRecords } = legs.update(body);
      for (const record of incrementalRecords) {
        expect(
          settledNodes.some(
            (node) => node === record.target || node.contains(record.target),
          ),
          `${mutationSignature(record)} after ${JSON.stringify(block)}`,
        ).toBe(false);
        expect(record.removedNodes.length, mutationSignature(record)).toBe(0);
      }
      expect(
        settledNodes.every((node) => node.parentNode === root),
        JSON.stringify(block),
      ).toBe(true);
    }
  });
});
