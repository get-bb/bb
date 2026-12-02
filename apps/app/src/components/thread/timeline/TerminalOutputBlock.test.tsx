// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TerminalOutputBlock } from "./TerminalOutputBlock";

afterEach(cleanup);

function renderOutput(output: string): HTMLElement {
  const { container } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={null}
      metadataLines={[]}
      output={output}
      streaming={false}
    />,
  );
  return container;
}

it("renders control sequences from real CLI output without leaking them as text", () => {
  const container = renderOutput(
    "\u001b[?25l\u001b]0;pnpm test\u0007\u001b]8;;file:///repo/a.ts\u001b\\\u001b[35ma.ts\u001b[0m\u001b]8;;\u001b\\\r\n" +
      "\u001b[1G\u001b[0KProgress 50%\rProgress 100%\u001b(B\r\n\u001b[?25h",
  );

  expect(container.textContent).toBe("a.ts\nProgress 100%\n");
  expect(container.innerHTML).toContain(
    '<span style="color:var(--ansi-5)">a.ts</span>',
  );
});

it("keeps combined and colon-form colours and ignores underline colours", () => {
  const container = renderOutput(
    "\u001b[1;38;5;196mhot\u001b[0m \u001b[38:2::0:128:255mcool\u001b[0m \u001b[4;58;2;255;0;31mwavy\u001b[0m\n",
  );

  expect(container.textContent).toBe("hot cool wavy\n");
  const html = container.innerHTML;
  expect(html).toContain('<b><span style="color:#ff0000">hot</span></b>');
  expect(html).toContain('<span style="color:#0080ff">cool</span>');
  expect(html).toContain("<u>wavy</u>");
  expect(html).not.toContain("var(--ansi-1)");
});

it.each(["", "\u001b[32m"])(
  "avoids background replacement passes for output without backgrounds (%j)",
  (prefix) => {
    const text = "build <ok> & ready\n".repeat(1_800);
    const replaceAll = vi.spyOn(String.prototype, "replaceAll");
    try {
      const container = renderOutput(`${prefix}${text}`);

      expect(container.textContent).toBe(text);
      expect(container.innerHTML).toContain("&lt;ok&gt; &amp; ready");
      expect(
        replaceAll.mock.calls.filter(
          ([pattern]) =>
            typeof pattern === "string" &&
            pattern.startsWith("background-color:"),
        ),
      ).toHaveLength(0);
    } finally {
      replaceAll.mockRestore();
    }
  },
);

it.each(Array.from({ length: 16 }, (_, index) => index))(
  "keeps contrast foregrounds for ANSI background %i",
  (colorIndex) => {
    const code = colorIndex < 8 ? 40 + colorIndex : 100 + colorIndex - 8;
    const container = renderOutput(`\u001b[${code}mreadable\u001b[0m`);

    expect(container.textContent).toBe("readable");
    expect(container.innerHTML).toContain(
      `background-color:var(--ansi-${colorIndex});color:var(--ansi-bg-fg-${colorIndex})`,
    );
  },
);

it("does not leak contrast foregrounds after resetting an ANSI background", () => {
  const container = renderOutput("\u001b[41mred\u001b[49mdefault\u001b[0m");

  expect(container.textContent).toBe("reddefault");
  expect(container.innerHTML).toContain(
    '<span style="background-color:var(--ansi-1);color:var(--ansi-bg-fg-1)">red</span>default',
  );
});
