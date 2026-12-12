// @vitest-environment jsdom
import { it, expect } from "vitest";
import { defineComponent } from "../../next.js";
import { fileOpener, type FileOpenerProps } from "../../slot-contracts.js";
import { loadPluginApp, renderSlot } from "../app.js";
it("uses native opener selection and preserves range identity and fallback", async () => {
  const seen: FileOpenerProps[] = [];
  const app = await loadPluginApp(
    defineComponent({
      runtime: "app",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.register(fileOpener, {
          id: "docs",
          title: "Docs",
          extensions: ["md"],
          filenames: ["README"],
          component(props) {
            seen.push(props);
            return <props.Original />;
          },
        });
      },
    }),
  );
  const registration = app.fileOpeners[0]!;
  expect(registration.filenames).toEqual(["readme"]);
  const range = { startLineNumber: 3, endLineNumber: 7 };
  const slot = renderSlot(registration, {
    path: "README",
    source: {
      kind: "host",
      threadId: null,
      projectId: null,
      environmentId: null,
      experimental_hostId: "remote",
    },
    experimental_lineRange: range,
    Original: () => <div>Built-in</div>,
  });
  expect(slot.container.textContent).toBe("Built-in");
  expect(seen[0]?.lineRange).toBe(range);
  expect(seen[0]?.source).toMatchObject({ hostId: "remote" });
  expect(seen[0]?.source).not.toHaveProperty("experimental_hostId");
  expect(seen[0]).not.toHaveProperty("experimental_lineRange");
  slot.unmount();
});
it("does not bypass native uniqueness checks", async () => {
  await expect(
    loadPluginApp(
      defineComponent({
        runtime: "app",
        inject: ["slots"],
        apply(ctx) {
          for (let i = 0; i < 2; i++)
            ctx.slots.register(fileOpener, {
              id: "docs",
              title: "Docs",
              extensions: [],
              component: () => null,
            });
        },
      }),
    ),
  ).rejects.toThrow(/duplicate/i);
});
