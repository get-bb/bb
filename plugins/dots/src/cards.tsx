import { useState } from "react";
import type { Attachments, Post } from "../contract";
import "./cards.css";

function Picture({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : (
    <img
      loading="lazy"
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function PostCard({
  post,
  onOpen,
}: {
  post: Post;
  onOpen?: (title: string) => boolean;
}) {
  const [unavailable, setUnavailable] = useState(false);
  if (post.kind === "article") {
    const card = (
      <>
        {post.image && <Picture src={post.image} />}
        <span>
          {post.title}
          {post.subtitle && <small>{post.subtitle}</small>}
        </span>
      </>
    );
    if (onOpen && (post.blocks?.length || post.url))
      return (
        <>
          <button
            type="button"
            className="dots-article"
            onClick={() => setUnavailable(!onOpen(post.title))}
          >
            {card}
          </button>
          {unavailable && (
            <small role="status">
              Side panel unavailable.{" "}
              {post.url && (
                <a href={post.url} target="_blank" rel="noreferrer">
                  Open in ChatGPT ↗
                </a>
              )}
            </small>
          )}
        </>
      );
    return post.url ? (
      <a
        className="dots-article"
        href={post.url}
        target="_blank"
        rel="noreferrer"
      >
        {card}
      </a>
    ) : (
      <div className="dots-article">{card}</div>
    );
  }
  const carousel = post.kind === "carousel";
  return (
    <ul
      className={carousel ? "dots-carousel" : "dots-list"}
      aria-label={carousel ? "Cards" : "List"}
    >
      {post.items.map(({ title, detail, emoji, image }, i) => (
        <li key={i}>
          {image ? (
            <Picture key={image} src={image} />
          ) : (
            emoji && <span className="dots-item-emoji">{emoji}</span>
          )}
          <span className="dots-item-text">
            {title}
            {detail && <small>{detail}</small>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OptionPicker({
  picker,
  onPick,
}: {
  picker: NonNullable<Attachments["picker"]>;
  onPick?: (selection: number) => Promise<boolean>;
}) {
  const [sent, setSent] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = picker.selected ?? sent;
  async function pick(index: number) {
    if (!onPick || sending || selected !== null) return;
    setFailed(false);
    setSending(true);
    try {
      if (await onPick(index)) setSent(index);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }
  return (
    <div
      className="dots-picker"
      role="group"
      aria-label="Reply options"
      aria-busy={sending}
    >
      {picker.options.map((option, i) => (
        <button
          type="button"
          key={i}
          aria-pressed={selected === i}
          disabled={!onPick || sending || selected !== null}
          onClick={() => void pick(i)}
        >
          {option}
          {selected === i && <span aria-hidden="true">✓</span>}
        </button>
      ))}
      {failed && (
        <small role="alert">
          Couldn’t send this choice. Check the thread and your access.
        </small>
      )}
    </div>
  );
}
