/**
 * A page, as BB draws one: flat on the canvas, a 48px header with its title, then one 728px
 * column of sections, each a title over bordered cards of rows. The shell's Settings and every
 * app's page are made of these, so a page an app draws in its frame looks like the shell's own.
 */
import { Badge } from "@astryxdesign/core/Badge";
import { List, ListItem } from "@astryxdesign/core/List";
import { MoreMenu, type MoreMenuProps } from "@astryxdesign/core/MoreMenu";
import { Text } from "@astryxdesign/core/Text";
import { InformationCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId, type ReactNode } from "react";

/** `data-*` attributes a piece puts on its element, for a page's tests to find it by. */
export type DataAttributes = {
  readonly [data: `data-${string}`]: string | undefined;
};

/**
 * What a page is drawn on: the canvas, filling the frame (or the shell's view), edge to edge.
 */
export function Sheet({ children }: { readonly children: ReactNode }) {
  return <div className="bbx-sheet">{children}</div>;
}

/**
 * The 48px bar at the top of a view, with a faint seam under it: the view's title (its one
 * level-1 heading), what follows the title (`children`: a menu, a mark), and actions at its
 * end. With no title it is bare, as BB's over a new thread: no seam.
 */
export function ViewHeader({
  title,
  strong = false,
  end,
  children,
  ...data
}: {
  readonly title?: ReactNode;
  /** The title in semibold, as a page of settings has it; a thread's title is regular. */
  readonly strong?: boolean;
  readonly end?: ReactNode;
  readonly children?: ReactNode;
} & DataAttributes) {
  return (
    <header
      className="bbx-header"
      data-bare={title === undefined ? "" : undefined}
      {...data}
    >
      {title !== undefined && (
        <h1 className="bbx-header-title" data-strong={strong ? "" : undefined}>
          {title}
        </h1>
      )}
      {children}
      {end !== undefined && <div className="bbx-header-end">{end}</div>}
    </header>
  );
}

/**
 * A view: its header over what scrolls (a `Column`, a thread). Beside a `Sidebar` in a
 * `SidebarLayout`, or alone on a `Sheet`.
 */
export function View({
  header,
  children,
  ...data
}: {
  /** A `ViewHeader`. */
  readonly header?: ReactNode;
  readonly children: ReactNode;
} & DataAttributes) {
  return (
    <div className="bbx-view" {...data}>
      {header}
      {children}
    </div>
  );
}

/**
 * What scrolls under a header, holding one column of sections: 728px, as BB's settings, or
 * 928px when `wide` (a grid of cards).
 */
export function Column({
  wide = false,
  children,
}: {
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="bbx-scroll">
      <div className="bbx-column" data-wide={wide ? "" : undefined}>
        {children}
      </div>
    </div>
  );
}

/**
 * A page: a `ViewHeader` with its title (the page's level-1 heading) and actions at its end,
 * then a `Column` with a line on the page at its head and the page's sections under it.
 * `data-*` attributes go on the page's element.
 */
export function Page({
  title,
  description,
  end,
  wide = false,
  children,
  ...data
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  /** Actions at the end of the header. */
  readonly end?: ReactNode;
  readonly wide?: boolean;
  readonly children: ReactNode;
} & DataAttributes) {
  return (
    <div className="bbx-page" {...data}>
      <ViewHeader title={title} strong end={end} />
      <Column wide={wide}>
        {description !== undefined && (
          <p className="bbx-page-lead">{description}</p>
        )}
        {children}
      </Column>
    </div>
  );
}

/**
 * A section of a page, as BB heads one: a 13px title (a level-2 heading), a line under it, an
 * action at its end (`end`: Add a computer), then its cards or groups.
 */
export function Section({
  title,
  description,
  end,
  children,
  ...data
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly end?: ReactNode;
  readonly children: ReactNode;
} & DataAttributes) {
  const id = useId();
  return (
    <section className="bbx-section" aria-labelledby={id} {...data}>
      <div className="bbx-section-head">
        <div className="bbx-section-titles">
          <h2 className="bbx-section-title" id={id}>
            {title}
          </h2>
          {description !== undefined && (
            <p className="bbx-section-description">{description}</p>
          )}
        </div>
        {end !== undefined && <div className="bbx-section-end">{end}</div>}
      </div>
      {children}
    </section>
  );
}

/**
 * A small label over a card of rows, inside a section. `list`: the rows are `ListRow`s (a
 * list, named by the label); without it, `Row`s.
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

/**
 * A bordered card of rows, divided, as BB's settings draw them: `Row`s, `EmptyRow`,
 * `UnderRow`, a `Note`. `muted`: a tinted card. A `Group` is one under a label.
 */
export function Card({
  muted = false,
  children,
  ...data
}: {
  readonly muted?: boolean;
  readonly children: ReactNode;
} & DataAttributes) {
  return (
    <div className="bbx-card" data-muted={muted ? "" : undefined} {...data}>
      {children}
    </div>
  );
}

/**
 * One row of a card, a setting: a mark before it (`start`: an icon, an avatar), what it is, a
 * line on what it does, what can be done at its end, and under its line what belongs to it
 * (`under`: a line to copy, a field).
 */
export function Row({
  start,
  title,
  strong = false,
  description,
  end,
  under,
  ...data
}: {
  readonly start?: ReactNode;
  readonly title: ReactNode;
  /** The title in medium weight, for a row that names a thing (a person, a computer). */
  readonly strong?: boolean;
  readonly description?: ReactNode;
  readonly end?: ReactNode;
  readonly under?: ReactNode;
} & DataAttributes) {
  return (
    <div
      className="bbx-row"
      data-top={under !== undefined ? "" : undefined}
      {...data}
    >
      {start !== undefined && <span className="bbx-row-start">{start}</span>}
      <div className="bbx-row-text">
        <span className="bbx-row-title" data-strong={strong ? "" : undefined}>
          {title}
        </span>
        {description !== undefined && (
          <span className="bbx-row-description">{description}</span>
        )}
        {under !== undefined && <div className="bbx-row-under">{under}</div>}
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
 * BB's note at the head of a page ("Where threads run"): a tinted card with an icon, a title
 * and a few words.
 */
export function Note({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <Card muted>
      <div className="bbx-note">
        <HugeiconsIcon
          icon={InformationCircleIcon}
          size={16}
          className="bbx-icon"
          aria-hidden
        />
        <div>
          <div className="bbx-note-title">{title}</div>
          <div className="bbx-note-text">{children}</div>
        </div>
      </div>
    </Card>
  );
}

/**
 * A row's facts on one line, as BB's meta line: each child a fact ("Linux", "home /root"), a gap
 * apart, wrapping when narrow. A `MetaDot` first says whether the thing is on.
 */
export function MetaLine({ children }: { readonly children: ReactNode }) {
  return <span className="bbx-meta">{children}</span>;
}

/**
 * A fact with a dot before it: green while on ("Online"), gray while off ("Offline"), or a
 * warning or an error.
 */
export function MetaDot({
  tone = "on",
  children,
}: {
  readonly tone?: "on" | "off" | "warning" | "error";
  readonly children: ReactNode;
}) {
  return (
    <span className="bbx-meta-dot" data-tone={tone}>
      {children}
    </span>
  );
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
 * A short, quiet mark beside a name ("Online", "Read-only", "Owner"): BB's quiet tag. Neutral
 * unless it says something is well or wrong. Its words are an element of their own, so the
 * mark carries no `title`.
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
