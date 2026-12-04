/**
 * A menu of choices (radio groups, check rows, actions) that is a bottom sheet on a phone.
 *
 * Astryx draws a DropdownMenu as a sheet only from its `items` data, which has no radio or
 * checkbox rows; written with children (radio groups) it is always the anchored popover. So the
 * menu is described once, as groups, and drawn twice: on a compact touch screen as the sheet,
 * each chosen row marked with a check; everywhere else as the popover's radio groups and check
 * rows, which keep their roles (menuitemradio, menuitemcheckbox) and their checked state.
 */
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  type DropdownMenuItemData,
  type DropdownMenuOption,
  type DropdownMenuProps,
} from "@astryxdesign/core/DropdownMenu";
import { Fragment, useState, type ReactNode } from "react";
import { useCompactTouch } from "~/hooks/useMediaQuery";
import { CheckIcon } from "~/lib/icons";

/** Attributes a row carries in the popover (tests and styles find rows by them). */
type RowAttributes = Readonly<Record<`data-${string}`, string>>;

export interface ChoiceMenuOption {
  readonly value: string;
  readonly label: string;
  readonly description?: ReactNode;
  readonly icon?: DropdownMenuItemData["icon"];
  readonly endContent?: ReactNode;
  readonly isDisabled?: boolean;
  readonly attributes?: RowAttributes;
}

export interface ChoiceMenuAction {
  readonly id: string;
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly icon?: DropdownMenuItemData["icon"];
  readonly endContent?: ReactNode;
  readonly isDisabled?: boolean;
  readonly attributes?: RowAttributes;
  readonly onClick: () => void;
}

export type ChoiceMenuGroup =
  | {
      readonly kind: "choice";
      readonly id: string;
      /** The group's heading; without one the group is unheaded in the popover. */
      readonly title?: string;
      /** A line under the heading, in the popover's heading and as the sheet's first row. */
      readonly note?: string;
      /** The radio group's accessible name. */
      readonly label: string;
      readonly value: string | undefined;
      readonly options: ReadonlyArray<ChoiceMenuOption>;
      readonly onChange: (value: string) => void;
      readonly hasCloseOnSelect?: boolean;
    }
  | {
      readonly kind: "check";
      readonly id: string;
      readonly label: string;
      readonly checked: boolean;
      readonly onChange: (checked: boolean) => void;
      readonly attributes?: RowAttributes;
    }
  | {
      /** Rows that each do something, under an optional heading. */
      readonly kind: "actions";
      readonly id: string;
      readonly title?: string;
      readonly actions: ReadonlyArray<ChoiceMenuAction>;
    }
  | {
      /** A heading alone, over the groups after it (the sheet has its own, its trigger's name). */
      readonly kind: "heading";
      readonly id: string;
      readonly title: string;
    }
  | {
      /** Settings shown but not changeable: a heading over a disabled row. */
      readonly kind: "info";
      readonly id: string;
      readonly title: string;
      readonly label: string;
    };

type ChoiceMenuProps = Omit<
  Extract<DropdownMenuProps, { children: ReactNode }>,
  "children" | "items" | "presentation"
> & {
  readonly groups: ReadonlyArray<ChoiceMenuGroup>;
};

const chosenMark = <CheckIcon aria-hidden className="size-4 shrink-0" />;

function sheetLabel(label: string, chosen: boolean): ReactNode {
  return chosen ? (
    <>
      {label}
      <span className="sr-only">, selected</span>
    </>
  ) : (
    label
  );
}

function sheetEnd(endContent: ReactNode, chosen: boolean): ReactNode {
  if (!chosen) return endContent;
  return endContent === undefined ? (
    chosenMark
  ) : (
    <span className="flex items-center gap-2">
      {endContent}
      {chosenMark}
    </span>
  );
}

/** The groups as the sheet's sections: each choice a row, the chosen one checked. */
function sheetItems(
  groups: ReadonlyArray<ChoiceMenuGroup>,
): DropdownMenuOption[] {
  const items: DropdownMenuOption[] = [];
  for (const group of groups) {
    if (group.kind === "heading") continue;
    if (items.length > 0) items.push({ type: "divider" });
    if (group.kind === "check") {
      items.push({
        id: group.id,
        label: sheetLabel(group.label, group.checked),
        endContent: sheetEnd(undefined, group.checked),
        hasCloseOnSelect: false,
        onClick: () => group.onChange(!group.checked),
      });
      continue;
    }
    if (group.kind === "actions") {
      const rows = group.actions.map((action) => ({
        id: action.id,
        label: action.label,
        ...(action.description === undefined
          ? {}
          : { description: action.description }),
        ...(action.icon === undefined ? {} : { icon: action.icon }),
        ...(action.endContent === undefined
          ? {}
          : { endContent: action.endContent }),
        ...(action.isDisabled === undefined
          ? {}
          : { isDisabled: action.isDisabled }),
        onClick: action.onClick,
      }));
      if (group.title === undefined) items.push(...rows);
      else
        items.push({
          type: "section",
          id: group.id,
          title: group.title,
          items: rows,
        });
      continue;
    }
    if (group.kind === "info") {
      items.push({
        type: "section",
        id: group.id,
        title: group.title,
        items: [{ label: group.label, isDisabled: true }],
      });
      continue;
    }
    items.push({
      type: "section",
      id: group.id,
      title: group.title ?? group.label,
      items: [
        ...(group.note === undefined
          ? []
          : [{ label: group.note, isDisabled: true }]),
        ...group.options.map((option) => {
          const chosen = option.value === group.value;
          return {
            id: option.value,
            label: sheetLabel(option.label, chosen),
            ...(option.description === undefined
              ? {}
              : { description: option.description }),
            ...(option.icon === undefined ? {} : { icon: option.icon }),
            endContent: sheetEnd(option.endContent, chosen),
            ...(option.isDisabled === undefined
              ? {}
              : { isDisabled: option.isDisabled }),
            ...(group.hasCloseOnSelect === undefined
              ? {}
              : { hasCloseOnSelect: group.hasCloseOnSelect }),
            onClick: () => {
              if (!chosen) group.onChange(option.value);
            },
          };
        }),
      ],
    });
  }
  return items;
}

function groupHeading(
  title: string | undefined,
  note: string | undefined,
): ReactNode {
  if (note === undefined) return title;
  return (
    <span className="flex flex-col gap-0.5">
      <span>{title}</span>
      <span className="max-w-56 font-normal text-pretty">{note}</span>
    </span>
  );
}

/** The groups as the popover's rows, divided. */
export function ChoiceMenuRows({
  groups,
}: {
  groups: ReadonlyArray<ChoiceMenuGroup>;
}) {
  return groups.map((group, index) => {
    const divider = index > 0 ? <DropdownMenuDivider /> : null;
    if (group.kind === "heading") {
      return (
        <Fragment key={group.id}>
          {divider}
          <DropdownMenuGroup title={group.title} />
        </Fragment>
      );
    }
    if (group.kind === "check") {
      return (
        <Fragment key={group.id}>
          {divider}
          <DropdownMenuCheckboxItem
            {...group.attributes}
            label={group.label}
            value={group.checked}
            onChange={group.onChange}
          />
        </Fragment>
      );
    }
    if (group.kind === "actions") {
      const rows = group.actions.map((action) => (
        <DropdownMenuItem
          key={action.id}
          {...action.attributes}
          label={action.label}
          {...(action.description === undefined
            ? {}
            : { description: action.description })}
          {...(action.icon === undefined ? {} : { icon: action.icon })}
          {...(action.endContent === undefined
            ? {}
            : { endContent: action.endContent })}
          {...(action.isDisabled === undefined
            ? {}
            : { isDisabled: action.isDisabled })}
          onClick={action.onClick}
        />
      ));
      return (
        <Fragment key={group.id}>
          {divider}
          {group.title === undefined ? (
            rows
          ) : (
            <DropdownMenuGroup title={group.title}>{rows}</DropdownMenuGroup>
          )}
        </Fragment>
      );
    }
    if (group.kind === "info") {
      return (
        <Fragment key={group.id}>
          {divider}
          <DropdownMenuGroup title={group.title}>
            <DropdownMenuItem label={group.label} isDisabled />
          </DropdownMenuGroup>
        </Fragment>
      );
    }
    const radios = (
      <DropdownMenuRadioGroup
        label={group.label}
        value={group.value}
        onChange={group.onChange}
        {...(group.hasCloseOnSelect === undefined
          ? {}
          : { hasCloseOnSelect: group.hasCloseOnSelect })}
      >
        {group.options.map((option) => (
          <DropdownMenuRadioItem
            key={option.value}
            {...option.attributes}
            value={option.value}
            label={option.label}
            {...(option.description === undefined
              ? {}
              : { description: option.description })}
            {...(option.icon === undefined ? {} : { icon: option.icon })}
            {...(option.endContent === undefined
              ? {}
              : { endContent: option.endContent })}
            {...(option.isDisabled === undefined
              ? {}
              : { isDisabled: option.isDisabled })}
          />
        ))}
      </DropdownMenuRadioGroup>
    );
    return (
      <Fragment key={group.id}>
        {divider}
        {group.title === undefined && group.note === undefined ? (
          radios
        ) : (
          <DropdownMenuGroup title={groupHeading(group.title, group.note)}>
            {radios}
          </DropdownMenuGroup>
        )}
      </Fragment>
    );
  });
}

export function ChoiceMenu({ groups, ...menu }: ChoiceMenuProps) {
  const inSheet = useCompactTouch();
  // Rows only while open: a closed menu stays in the page, and its words would be read as the
  // page's.
  const [ownOpen, setOwnOpen] = useState(false);
  const open = menu.isMenuOpen ?? ownOpen;
  const onOpenChange = (next: boolean) => {
    setOwnOpen(next);
    menu.onOpenChange?.(next);
  };
  if (inSheet) {
    return (
      <DropdownMenu
        {...menu}
        isMenuOpen={open}
        onOpenChange={onOpenChange}
        presentation="bottom-sheet"
        items={open ? sheetItems(groups) : []}
      />
    );
  }
  return (
    <DropdownMenu {...menu} isMenuOpen={open} onOpenChange={onOpenChange}>
      {open ? <ChoiceMenuRows groups={groups} /> : null}
    </DropdownMenu>
  );
}
