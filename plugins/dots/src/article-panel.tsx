import { useState } from "react";
import { Device, Ui } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import type { ThreadActionTabProps } from "@get-bb/plugin/ui";
import { z } from "zod";
import { Dots, id, type ArticleBlock, type Post } from "../contract";
import "./article.css";

export const articleTab = {
  id: "article",
  context: { kind: "thread" },
  availability: "action",
} as const;
const address = z.object({
  messageId: id,
  index: z.number().int().nonnegative(),
});

function Checklist({
  items,
  checked,
}: Extract<ArticleBlock, { kind: "checklist" }>) {
  const [values, setValues] = useState(checked);
  const done = values.filter(Boolean).length;
  return (
    <section className="dots-checklist">
      {items.map((item, i) => (
        <label key={i}>
          <input
            type="checkbox"
            checked={values[i]}
            onChange={() =>
              setValues((old) => old.map((v, j) => (i === j ? !v : v)))
            }
          />
          <span>{item}</span>
        </label>
      ))}
      <div>
        <progress value={done} max={items.length} />
        {done}/{items.length} complete
      </div>
    </section>
  );
}

function Product({
  inputs,
  unit,
  digits,
}: Extract<ArticleBlock, { kind: "product" }>) {
  const initial = inputs.map((input) => input.value);
  const [values, setValues] = useState(initial);
  const device = useService(Device);
  const [copy, setCopy] = useState("Copy receipt");
  const format = (n: number) => unit + n.toFixed(digits);
  const total = format(values[0] * values[1]);
  const labels = [String(values[0]), format(values[1])];
  const receipt = inputs
    .map(({ label }, i) => label + ": " + labels[i])
    .concat("Total: " + total)
    .join("\n");
  return (
    <section className="dots-product">
      {inputs.map(({ label, min, max, step }, i) => (
        <label key={i}>
          <span>
            {label}
            <strong>{labels[i]}</strong>
          </span>
          <input
            type="range"
            aria-label={label}
            min={min}
            max={max}
            step={step}
            value={values[i]}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              setValues((old) => old.map((v, j) => (j === i ? value : v)));
              setCopy("Copy receipt");
            }}
          />
        </label>
      ))}
      <output aria-live="polite">
        Total <strong>{total}</strong>
      </output>
      <div>
        <button
          type="button"
          onClick={() => {
            setValues(initial);
            setCopy("Copy receipt");
          }}
        >
          Reset
        </button>
        <button
          type="button"
          onClick={() => {
            void device
              .copyToClipboard({ text: receipt })
              .catch(() => false)
              .then((ok) => setCopy(ok ? "Copied" : "Copy failed"));
          }}
        >
          {copy}
        </button>
      </div>
    </section>
  );
}

function Block({ block }: { block: ArticleBlock }) {
  switch (block.kind) {
    case "markdown":
      return <Ui.Markdown content={block.text} />;
    case "checklist":
      return <Checklist {...block} />;
    case "product":
      return <Product {...block} />;
    case "illustration":
      return (
        <img
          className="dots-illustration"
          alt="Article illustration"
          src={
            "data:image/svg+xml;charset=utf-8," + encodeURIComponent(block.svg)
          }
        />
      );
    case "bars": {
      const max = Math.max(1, ...block.rows.map((r) => r.value));
      return (
        <figure className="dots-bars">
          <figcaption>{block.label}</figcaption>
          {block.rows.map(({ name, value }, i) => (
            <div key={i}>
              <span>{name}</span>
              <span>
                <i style={{ width: (value / max) * 100 + "%" }} />
              </span>
              <strong>{value}</strong>
            </div>
          ))}
        </figure>
      );
    }
  }
}

export function ArticleView({
  post,
}: {
  post: Extract<Post, { kind: "article" }>;
}) {
  return (
    <article className="dots-reader" aria-label={post.title}>
      {post.blocks?.length ? (
        post.blocks.map((block, i) => <Block key={i} block={block} />)
      ) : (
        <>
          {post.image && (
            <img referrerPolicy="no-referrer" alt="" src={post.image} />
          )}
          <h2>{post.title}</h2>
          {post.subtitle && <p>{post.subtitle}</p>}
        </>
      )}
      {post.url && (
        <a href={post.url} target="_blank" rel="noreferrer">
          Open in ChatGPT ↗
        </a>
      )}
    </article>
  );
}

export function ArticlePanel({ threadId, params }: ThreadActionTabProps) {
  const { data, status } = useObserve(useService(Dots).attachments(threadId));
  if (status === "error") return <p role="alert">Can’t load this article.</p>;
  if (!data) return <p role="status">Loading article…</p>;
  const target = address.safeParse(params).data;
  const messages = Object.values(data);
  const post = target
    ? messages.find((m) => m.messageId === target.messageId)?.posts?.[
        target.index
      ]
    : params === null
      ? messages
          .flatMap((m) => m.posts ?? [])
          .findLast((p) => p.kind === "article")
      : null;
  return post?.kind === "article" ? (
    <ArticleView key={JSON.stringify(params)} post={post} />
  ) : (
    <p>No article available in this thread.</p>
  );
}
