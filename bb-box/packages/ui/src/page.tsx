/**
 * A page as the shell's Settings draws one: a sheet, a title, sections, groups of rows. Each
 * piece is the markup and the style the shell had, so a page an app draws in its frame looks
 * like the shell's own.
 */
import { Badge } from "@astryxdesign/core/Badge";
import { Heading } from "@astryxdesign/core/Heading";
import { List, ListItem } from "@astryxdesign/core/List";
import { MoreMenu, type MoreMenuProps } from "@astryxdesign/core/MoreMenu";
import { Text } from "@astryxdesign/core/Text";
import { useId, type ReactNode } from "react";

/** The surface in front of the window's background, inside the shell's gap. */
export function Sheet({ children }: { readonly children: ReactNode }) {
  return <div className="bbx-sheet">{children}</div>;
}

/** `data-*` attributes a piece puts on its element, for a page's tests to find it by. */
export type DataAttributes = {
  readonly [data: `data-${string}`]: string | undefined;
};

/**
 * A page's title (a level-1 heading) and a line under it, over its sections, scrolling.
 * `data-*` attributes go on the page's element.
 */
export function Page({
  title,
  description,
  children,
  ...data
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children: ReactNode;
} & DataAttributes) {
  return (
    <div className="bbx-page" {...data}>
      <div className="bbx-page-inner">
        <div className="bbx-page-head">
          <Heading level={1}>{title}</Heading>
          {description !== undefined && (
            <Text as="p" type="body" color="secondary">
              {description}
            </Text>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

/** A section of a page: a level-2 heading, a line under it, then its groups. */
export function Section({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="bbx-section" aria-labelledby={id}>
      <div className="bbx-section-head">
        <Heading level={2} id={id}>
          {title}
        </Heading>
        {description !== undefined && (
          <Text as="p" type="body" color="secondary">
            {description}
          </Text>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * A small title over a box of rows, divided. `list`: the rows are `ListRow`s (a list, named by
 * the title); without it, `Row`s.
 */
export function Group({
  title,
  list = false,
  children,
}: {
  readonly title: string;
  readonly list?: boolean;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="bbx-group" aria-labelledby={id}>
      <h3 className="bbx-group-title" id={id}>
        {title}
      </h3>
      {list ? (
        <div className="bbx-group-box" data-list="">
          <List hasDividers aria-labelledby={id}>
            {children}
          </List>
        </div>
      ) : (
        <div className="bbx-group-box">{children}</div>
      )}
    </section>
  );
}

/** One setting: what it is, a line on what it does, and what can be done on the right. */
export function Row({
  title,
  description,
  end,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly end?: ReactNode;
}) {
  return (
    <div className="bbx-row">
      <div className="bbx-row-text">
        <Text type="body" weight="medium">
          {title}
        </Text>
        {description !== undefined && (
          <Text type="supporting" color="secondary">
            {description}
          </Text>
        )}
      </div>
      {end !== undefined && <div className="bbx-row-end">{end}</div>}
    </div>
  );
}

/**
 * One thing in a list (a person, a computer): its name with its marks, its lines below (those
 * that are null are left out), and on the right its actions, then its menu. `data-*` attributes
 * go on the row's element, for a page's tests to find it by.
 */
export function ListRow({
  start,
  name,
  marks,
  lines = [],
  end,
  menu,
  ...data
}: {
  readonly start?: ReactNode;
  readonly name: string;
  readonly marks?: ReactNode;
  readonly lines?: ReadonlyArray<ReactNode>;
  readonly end?: ReactNode;
  /** The menu's items, as Astryx's `MoreMenu` takes them; its label is "More actions for <name>". */
  readonly menu?: MoreMenuProps["items"];
} & DataAttributes) {
  const shown = lines.filter(
    (line) => line !== null && line !== undefined && line !== false,
  );
  return (
    <ListItem
      {...data}
      // Several lines: the name and the actions stay at the top.
      {...(shown.length > 1 ? { align: "start" as const } : {})}
      startContent={start}
      label={
        marks === undefined ? (
          name
        ) : (
          <span className="bbx-row-label">
            <span>{name}</span>
            {marks}
          </span>
        )
      }
      description={
        shown.length === 0 ? undefined : shown.length === 1 ? (
          shown[0]
        ) : (
          <span className="bbx-row-lines">
            {/* The lines of one row never reorder, so their place is their key. */}
            {shown.map((line, index) => (
              <span key={index}>{line}</span>
            ))}
          </span>
        )
      }
      endContent={
        end === undefined && menu === undefined ? undefined : (
          <span className="bbx-row-end">
            {end}
            {menu !== undefined && (
              <MoreMenu
                size="sm"
                label={`More actions for ${name}`}
                alignment="end"
                items={menu}
              />
            )}
          </span>
        )
      }
    />
  );
}

/** What a group says while it has nothing in it yet ("No computers yet."), in place of rows. */
export function EmptyRow({ children }: { readonly children: ReactNode }) {
  return (
    // A block, as a row is: Text is inline unless told, and an inline line takes none of the
    // row's room round it.
    <Text
      as="p"
      type="body"
      color="secondary"
      display="block"
      className="bbx-empty"
    >
      {children}
    </Text>
  );
}

/**
 * A line in a group that belongs to the row above it (a command to run, a link just made, what
 * went wrong with it): under that row, with no divider between.
 */
export function UnderRow({ children }: { readonly children: ReactNode }) {
  return <div className="bbx-under">{children}</div>;
}

/**
 * What was refused, said where it happened: in the error color, announced (`role="alert"`).
 * Kept in the page while there is nothing to say, so that it is announced when there is; drawn
 * only then. `inline`: in a line of text (a row's lines), not a paragraph of its own.
 */
export function Refusal({
  inline = false,
  children,
}: {
  readonly inline?: boolean;
  readonly children?: ReactNode;
}) {
  const Element = inline ? "span" : "p";
  return (
    <Element role="alert" className="bbx-refusal">
      {children === false ? null : children}
    </Element>
  );
}

/**
 * A short, quiet mark beside a name ("Online", "Read-only", "Owner"). Neutral unless it says
 * something is well or wrong. Its words are an element of their own, so the mark carries no
 * `title`.
 */
export function Mark({
  tone = "neutral",
  children,
}: {
  readonly tone?: "neutral" | "success" | "warning" | "error";
  readonly children: string;
}) {
  return <Badge variant={tone} label={<span>{children}</span>} />;
}
