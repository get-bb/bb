import { z } from "zod";
import type { ArticleBlock } from "../contract";

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const chart = z.object({
  charts_widget_v2: z.object({
    content: z.object({
      chartType: z.literal("bar"),
      xKey: z.string(),
      series: z.tuple([
        z.object({ dataKey: z.string(), label: z.string().optional() }),
      ]),
      data: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
    }),
  }),
});
function bars(data: string): ArticleBlock | null {
  const parsed = chart.safeParse(json(data));
  if (!parsed.success) return null;
  const {
    xKey,
    series: [series],
    data: values,
  } = parsed.data.charts_widget_v2.content;
  const rows = [];
  for (const record of values) {
    const name = record[xKey],
      value = record[series.dataKey];
    if (
      typeof name !== "string" ||
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0
    )
      return null;
    rows.push({ name, value });
  }
  return { kind: "bars", label: series.label ?? series.dataKey, rows };
}

function checklist(source: string): ArticleBlock | null {
  if (!source.includes("<checkbox")) return null;
  const labels = source.match(
    /\{@body\s+const\s+(\w+)\s*=\s*(\[[^\n]*?\])\s*\}/,
  );
  const state = source.match(/DIL\.useState\((\[[^\]\n]*\])\)/);
  if (!labels || !state || !source.includes("{#each " + labels[1] + " as "))
    return null;
  const items = z.array(z.string()).min(1).max(100).safeParse(json(labels[2]));
  const checked = z.array(z.boolean()).safeParse(json(state[1]));
  if (
    !items.success ||
    !checked.success ||
    checked.data.length !== items.data.length
  )
    return null;
  return { kind: "checklist", items: items.data, checked: checked.data };
}

function product(
  source: string,
): Extract<ArticleBlock, { kind: "product" }> | null {
  const defaults = new Map<string, number>();
  for (const match of source.matchAll(
    /\{@body\s+const\s+\[(\w+),\s*\w+\]\s*=\s*DIL\.useState\(([\d.]+)\)/g,
  ))
    defaults.set(match[1], Number(match[2]));
  const inputs = [];
  const names = [];
  let label = "";
  for (const match of source.matchAll(
    /<label>([^<\n]+)<\/label>|<slider\s+([^<>]+)>/g,
  )) {
    if (match[1]) {
      label = match[1];
      continue;
    }
    const attrs = new Map(
      Array.from(match[2].matchAll(/\b(\w+)=\{([\w.]+)\}/g), (x) => [
        x[1],
        x[2],
      ]),
    );
    const name = attrs.get("value") ?? "";
    const value = defaults.get(name);
    const min = Number(attrs.get("min")),
      max = Number(attrs.get("max")),
      step = Number(attrs.get("step"));
    if (
      !label ||
      value === undefined ||
      ![value, min, max, step].every(Number.isFinite) ||
      min >= max ||
      step <= 0 ||
      value < min ||
      value > max
    )
      return null;
    names.push(name);
    inputs.push({ label, value, min, max, step });
    label = "";
  }
  const total = source.match(
    /([$€£¥]?)\{\((\w+)\s*\*\s*(\w+)\)\.toFixed\(([0-6])\)\}/,
  );
  if (
    inputs.length !== 2 ||
    !total ||
    names[0] !== total[2] ||
    names[1] !== total[3]
  )
    return null;
  return {
    kind: "product",
    inputs: [inputs[0], inputs[1]],
    unit: total[1],
    digits: Number(total[4]),
  };
}

export function readArticle(
  markdown: string | null | undefined,
  source = "",
): ArticleBlock[] {
  if (!markdown) return [];
  const blocks: ArticleBlock[] = [];
  const controls = source.length <= 120000 ? source : "";
  let tasks = checklist(controls);
  let calculator = product(controls);
  const lines = markdown.split(/\r?\n/);
  let text: string[] = [];
  function flush() {
    const content = text.join("\n").trim();
    if (content) blocks.push({ kind: "markdown", text: content });
    text = [];
  }
  for (let i = 0; i < lines.length; i++) {
    if (blocks.length >= 100) return [];
    const line = lines[i];
    if (line.startsWith("```")) {
      const end = lines.indexOf("```", i + 1);
      if (end === -1) {
        text.push(lines.slice(i).join("\n"));
        break;
      }
      if (line === "```svg") {
        flush();
        blocks.push({
          kind: "illustration",
          svg: lines
            .slice(i + 1, end)
            .join("\n")
            .replace(/[\ud800-\udfff]/gu, "\ufffd"),
        });
      } else text.push(lines.slice(i, end + 1).join("\n"));
      i = end;
      continue;
    }
    if (
      tasks?.kind === "checklist" &&
      line.startsWith("/" + tasks.items.length + " ")
    ) {
      flush();
      blocks.push(tasks);
      tasks = null;
      continue;
    }
    if (
      calculator &&
      line === calculator.inputs[0].label &&
      lines[i + 2] === "> **Slider**"
    ) {
      const end = lines
        .slice(i, i + 50)
        .findIndex((s) => /^\[[^\]]+\] \[[^\]]+\]$/.test(s));
      if (
        end > 0 &&
        lines.slice(i, i + end).includes(calculator.inputs[1].label)
      ) {
        flush();
        blocks.push(calculator);
        calculator = null;
        i += end;
        continue;
      }
    }
    const widget = line.match(/^\ue200genui\ue202(.+)\ue201$/u);
    if (widget) {
      flush();
      blocks.push(
        bars(widget[1]) ?? {
          kind: "markdown",
          text: "*Open in ChatGPT to see this visualization.*",
        },
      );
      continue;
    }
    text.push(
      line
        .replace(
          /\ue200url\ue202([^\ue202]+)\ue202([^\ue201]+)\ue201/gu,
          (_, label: string, url: string) =>
            /^https:\/\/[^\s()<>]+$/.test(url)
              ? "[" + label.replace(/[[\]]/g, "") + "](" + url + ")"
              : label,
        )
        .replaceAll("<", "&lt;")
        .replaceAll("![", "&#33;["),
    );
  }
  flush();
  return blocks;
}
