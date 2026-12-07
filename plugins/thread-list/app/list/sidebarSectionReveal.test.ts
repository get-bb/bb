import { expect, it } from "vitest";
import { makeSidebarThread } from "../model/fixtures.js";
import { buildSectionThreadList } from "../model/project-thread-groups.js";
import { resolveThreadRevealExpansion } from "./useSidebarThreadReveal.js";

it("reveals the custom section containing a selected chronological child", () => {
  const root = makeSidebarThread({ id: "root", sectionId: "section-focus" });
  const child = makeSidebarThread({ id: "child", parentThreadId: root.id });
  const threads = [root, child];

  const [section] = buildSectionThreadList(threads);
  expect(section).toMatchObject({
    kind: "section",
    group: {
      key: "chronological::section-focus",
      items: [
        {
          kind: "thread",
          node: {
            thread: { id: root.id },
            children: [{ kind: "thread", node: { thread: { id: child.id } } }],
          },
        },
      ],
    },
  });

  const { expansion, threadIdsToExpand } = resolveThreadRevealExpansion({
    thread: child,
    threadById: new Map(threads.map((item) => [item.id, item])),
    effectivePinnedThreadIds: new Set(),
    organizationMode: "chronological",
    personalProjectId: null,
  });

  expect([...threadIdsToExpand]).toEqual([root.id]);
  expect(expansion).toEqual({ sectionKey: "chronological::section-focus" });
});
