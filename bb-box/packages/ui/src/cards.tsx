/**
 * A grid of cards, as BB's installed plugins: an app on Home, an app in Settings' Apps.
 */
import type { MouseEvent, ReactNode } from "react";
import type { DataAttributes } from "./page.tsx";

/** Cards side by side, as many as fit (at least 208px each), wrapping. */
export function CardGrid({ children }: { readonly children: ReactNode }) {
  return <div className="bbx-grid">{children}</div>;
}

/**
 * One app's card: its icon (a 16px image or glyph, or a letter) and name, a line on it, and a
 * foot (a status line, its actions). A link when it has an `href` (Home's, to open the app);
 * `removed`: dashed, as a removed app in Settings.
 */
export function AppCard({
  icon,
  name,
  headEnd,
  description,
  foot,
  href,
  onClick,
  removed = false,
  ...data
}: {
  readonly icon: ReactNode;
  readonly name: string;
  /** An action after the name, on a non-link card. */
  readonly headEnd?: ReactNode;
  readonly description?: ReactNode;
  readonly foot?: ReactNode;
  readonly href?: string;
  readonly onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly removed?: boolean;
} & DataAttributes) {
  const content = (
    <>
      <div className="bbx-app-head">
        <span className="bbx-app-icon" aria-hidden>
          {icon}
        </span>
        <span className="bbx-app-name">{name}</span>
        {headEnd}
      </div>
      {description !== undefined && (
        <div className="bbx-app-text">{description}</div>
      )}
      {foot !== undefined && <div className="bbx-app-foot">{foot}</div>}
    </>
  );
  const shared = {
    className: "bbx-app-card",
    "data-removed": removed ? "" : undefined,
    ...data,
  };
  return href === undefined ? (
    <div {...shared}>{content}</div>
  ) : (
    <a href={href} onClick={onClick} {...shared}>
      {content}
    </a>
  );
}
