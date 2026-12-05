import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "@bb-box/agents-protocol";
import { AuthSettingsWriteScope } from "@bb-box/agents-shared/types";
import { Card } from "@astryxdesign/core/Card";
import { OutlineHeading } from "../common/OutlineHeading";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import * as Equal from "effect/Equal";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ComponentPropsWithoutRef,
  type ReactNode,
  useContext,
} from "react";

import { Undo2Icon } from "~/lib/icons";
import { PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useAppSettings } from "../../state/appSettings";
import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import {
  WorkspacePageContainer,
  type WorkspacePageWidth,
} from "../WorkspacePageContainer";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import {
  SettingInheritance,
  type SettingInheritanceState,
} from "./SettingInheritance";

const EMPTY_SETTING_KEYS: readonly (keyof AppSettings)[] = [];

declare module "@tanstack/react-router" {
  interface HistoryState {
    settingsTargetHighlight?: boolean;
  }
}

interface SettingsSearchTargetContextValue {
  readonly targetId: string | null;
  readonly highlightTarget: boolean;
  readonly onTargetHandled: () => void;
}

const noop = () => undefined;
const SettingsSearchTargetContext =
  createContext<SettingsSearchTargetContextValue>({
    targetId: null,
    highlightTarget: true,
    onTargetHandled: noop,
  });

function SettingsSearchTargetProvider({
  targetId,
  highlightTarget = true,
  onTargetHandled = noop,
  children,
}: {
  targetId: string | null;
  highlightTarget?: boolean;
  onTargetHandled?: () => void;
  children: ReactNode;
}) {
  const value = { targetId, highlightTarget, onTargetHandled };
  return (
    <SettingsSearchTargetContext value={value}>
      {children}
    </SettingsSearchTargetContext>
  );
}

function scrollAndFocusSettingsTarget(
  target: HTMLElement,
  highlight = true,
): void {
  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const markedScrollTarget =
    typeof target.querySelector === "function"
      ? target.querySelector<HTMLElement>(
          ":scope > [data-settings-scroll-target]",
        )
      : null;
  const scrollTarget =
    markedScrollTarget ??
    (target.tagName === "SECTION" && target.firstElementChild
      ? (target.firstElementChild as HTMLElement)
      : target);
  scrollTarget.scrollIntoView({
    behavior: prefersReducedMotion ? "auto" : "smooth",
    block: "center",
  });
  target.focus({ preventScroll: true });
  target.classList.remove("settings-search-target-pulse");
  if (!highlight || prefersReducedMotion) return;
  void target.offsetWidth;
  target.classList.add("settings-search-target-pulse");
  target.addEventListener(
    "blur",
    () => target.classList.remove("settings-search-target-pulse"),
    {
      once: true,
    },
  );
}

export function useSettingsSearchTargetId(): string | null {
  return useContext(SettingsSearchTargetContext).targetId;
}

export function useSettingsSearchTarget<T extends HTMLElement>(
  id: string | undefined,
) {
  const { targetId, highlightTarget, onTargetHandled } = useContext(
    SettingsSearchTargetContext,
  );
  const isSearchTarget = id !== undefined && id === targetId;
  const targetRef = (target: T | null) => {
    if (target && isSearchTarget) {
      scrollAndFocusSettingsTarget(target, highlightTarget);
      onTargetHandled();
    }
  };

  return targetRef;
}

/**
 * The rows of a section, on one card with hairlines between them. `plain` drops the card for
 * content that draws its own surfaces (the theme library, a list of cards).
 */
export function SettingsGroup({
  variant = "grouped",
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  variant?: "grouped" | "plain";
}) {
  if (variant === "plain") {
    return (
      <div {...props} className={cn("flex flex-col gap-3", className)}>
        {children}
      </div>
    );
  }
  return (
    <Card
      {...props}
      padding={0}
      data-settings-group=""
      className={cn(
        "relative overflow-visible [&>*+*]:border-t [&>*+*]:border-(--color-border)",
        className,
      )}
    >
      {children}
    </Card>
  );
}

/**
 * A section of a settings page: a heading, an optional one-line description, and its rows on a
 * card. The heading is a level-2 heading in a `<section>` (end-to-end tests find sections so).
 */
export function SettingsSection({
  title,
  description,
  hideTitle = false,
  icon,
  titleAction,
  headerAction,
  variant = "grouped",
  children,
  className,
  ...sectionProps
}: Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title: string;
  description?: ReactNode;
  hideTitle?: boolean;
  icon?: ReactNode;
  titleAction?: ReactNode;
  headerAction?: ReactNode;
  variant?: "grouped" | "plain";
  children: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLElement>(sectionProps.id);

  return (
    <section
      {...sectionProps}
      ref={targetRef}
      tabIndex={sectionProps.id ? -1 : sectionProps.tabIndex}
      className={cn("flex flex-col", !hideTitle && "gap-2", className)}
    >
      {hideTitle ? (
        <h2 className="sr-only">{title}</h2>
      ) : (
        <div
          data-settings-scroll-target
          className="flex min-h-7 items-end justify-between gap-4"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1">
              {/* A section's name leads its group: 13px semibold in the text colour, over rows
                  whose own names are a weight down (medium), so a group reads before what is
                  in it. */}
              <OutlineHeading
                level={2}
                look={4}
                style={{
                  fontSize: "0.8125rem",
                  lineHeight: "1.25rem",
                  fontWeight: 600,
                }}
              >
                <span className="flex items-center gap-2">
                  {icon}
                  {title}
                </span>
              </OutlineHeading>
              {titleAction}
            </div>
            {description ? (
              <Text as="p" type="supporting">
                {description}
              </Text>
            ) : null}
          </div>
          {headerAction ? (
            <div className="flex min-h-7 shrink-0 items-center justify-end gap-2">
              {headerAction}
            </div>
          ) : null}
        </div>
      )}
      <SettingsGroup
        data-settings-scroll-target={hideTitle ? "" : undefined}
        variant={variant}
      >
        {children}
      </SettingsGroup>
    </section>
  );
}

/** Shows a control greyed out and inert, and says why on hover or focus. */
function InertControl({
  message,
  children,
}: {
  message: string;
  children: ReactNode;
}) {
  return (
    <Tooltip content={message} placement="above">
      <span
        tabIndex={0}
        className="flex w-full items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--focus-outline-color) @min-[32rem]/settings-row:w-auto"
      >
        <span
          inert
          className="flex w-full items-center gap-2 opacity-50 @min-[32rem]/settings-row:w-auto"
        >
          {children}
        </span>
      </span>
    </Tooltip>
  );
}

/**
 * One setting: its title and description on the left, its control on the right (below on a
 * narrow row), and anything else (a preview, a list) under both as `children`.
 *
 * `serverScoped` marks rows whose value lives in the primary environment's settings.json; where
 * there is no primary (the hosted app) the control goes inert with a tooltip instead of showing
 * an editable default that would never save.
 *
 * Controls are Astryx form controls at `size="sm"` with their label hidden (the row's title is
 * what the eye reads): `Switch`, `Selector`, `TextInput`, `NumberInput`, `SegmentedControl`,
 * `Button`.
 */
export function SettingsRow({
  title,
  description,
  status,
  resetAction,
  control,
  serverScoped = false,
  settingKeys = EMPTY_SETTING_KEYS,
  children,
  className,
  ...rowProps
}: Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  resetAction?: ReactNode;
  control?: ReactNode;
  serverScoped?: boolean;
  settingKeys?: readonly (keyof AppSettings)[];
  children?: ReactNode;
}) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(rowProps.id);
  const context = useOptionalSettingsScope();
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryCanWrite = useEnvironmentScope(AuthSettingsWriteScope);
  const canWriteSettings = context
    ? context.environment !== null && primaryCanWrite
    : primaryCanWrite;
  const unavailable =
    serverScoped &&
    (!canWriteSettings || (context !== null && context.environment === null));
  const appSettings = useAppSettings();
  const environmentSettings = context?.environment ? appSettings : undefined;
  const renderedReset = unavailable ? null : resetAction;
  const unavailableMessage = !canWriteSettings
    ? `This connection lacks permission to change settings on ${
        context
          ? (context.environment?.label ?? "the selected environment")
          : (primaryEnvironment?.label ?? "the primary environment")
      }.`
    : context
      ? "Reconnect the selected environment to change this setting."
      : PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE;
  const renderedControl =
    unavailable && control ? (
      <InertControl message={unavailableMessage}>{control}</InertControl>
    ) : (
      control
    );
  const customized =
    environmentSettings !== undefined &&
    settingKeys.some(
      (key) =>
        !Equal.equals(environmentSettings[key], DEFAULT_APP_SETTINGS[key]),
    );
  const inheritance: { state: SettingInheritanceState; summary: string } =
    customized
      ? { state: "environment", summary: "Set on the environment" }
      : { state: "default", summary: "Built-in default" };
  const renderedInheritance =
    context?.environment &&
    environmentSettings &&
    serverScoped &&
    settingKeys.length > 0 ? (
      <SettingInheritance
        state={inheritance.state}
        summary={inheritance.summary}
        environmentLabel={context.environment.label}
        settings={environmentSettings}
        keys={settingKeys}
      />
    ) : null;
  const revealOnRowHover =
    "inline-flex shrink-0 items-center opacity-0 transition-opacity group-hover/settings-row:opacity-100 group-focus-within/settings-row:opacity-100 pointer-coarse:opacity-100 -my-1";

  return (
    <div
      {...rowProps}
      ref={targetRef}
      tabIndex={rowProps.id ? -1 : rowProps.tabIndex}
      data-slot="settings-row"
      className={cn(
        "@container/settings-row group/settings-row px-4 aria-disabled:opacity-60",
        children ? "pt-3.5 pb-2" : "py-3.5",
        className,
      )}
    >
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_minmax(10rem,auto)] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-h-5 items-center gap-1">
            {/* The look's own weight (bold) is set inline by OutlineHeading, over `weight`. */}
            <OutlineHeading level={3} look={4} style={{ fontWeight: 500 }}>
              {title}
            </OutlineHeading>
            {/* agents: where a value comes from, and its reset, show on the row in hand. */}
            {renderedInheritance ? (
              <span className={revealOnRowHover}>{renderedInheritance}</span>
            ) : null}
            {renderedReset ? (
              <span className={revealOnRowHover}>{renderedReset}</span>
            ) : null}
          </div>
          {description ? (
            <Text
              as="p"
              type="supporting"
              className="max-w-[40rem] text-pretty"
            >
              {description}
            </Text>
          ) : null}
          {status ? (
            <Text as="div" type="supporting" className="pt-0.5">
              {status}
            </Text>
          ) : null}
        </div>
        {renderedControl ? (
          <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end">
            {renderedControl}
          </div>
        ) : null}
      </div>
      {unavailable && children ? (
        <div inert className="opacity-50">
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/** The undo arrow beside a row's title that puts the setting back to its default. */
export function SettingResetButton({
  label,
  tooltip = "Reset to default",
  disabled = false,
  onClick,
}: {
  label: string;
  tooltip?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      label={`Reset ${label} to default`}
      tooltip={tooltip}
      isDisabled={disabled}
      icon={<Undo2Icon className="size-3.5" />}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    />
  );
}

/**
 * The scrolling page a settings page sits in. With a `title` it opens with the page's heading
 * and an optional description, as Astryx's settings pages do.
 */
export function SettingsPageContainer({
  title,
  description,
  actions,
  children,
  className,
  width = "readable",
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  width?: WorkspacePageWidth;
}) {
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const highlightTarget = useLocation({
    select: (location) => location.state.settingsTargetHighlight !== false,
  });
  const targetId = hash.replace(/^#/, "") || null;
  const clearTargetHash = () => {
    void navigate({
      hash: "",
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  return (
    <SettingsSearchTargetProvider
      targetId={targetId}
      highlightTarget={highlightTarget}
      onTargetHandled={clearTargetHash}
    >
      <div
        className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
        data-settings-page-scroll
      >
        <WorkspacePageContainer
          width={width}
          className={cn("gap-8", className)}
        >
          {title ? (
            <SettingsPageHeader
              title={title}
              description={description}
              actions={actions}
            />
          ) : null}
          {children}
        </WorkspacePageContainer>
      </div>
    </SettingsSearchTargetProvider>
  );
}

/** A settings page's heading: its name, what it is for, and page-wide actions on the right. */
export function SettingsPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        {/* agents: the header above names the page, as BB's settings do: its heading is
            still the page's first, for whoever reads it by headings. */}
        <div className="sr-only">
          <OutlineHeading level={1} look={2}>
            {title}
          </OutlineHeading>
        </div>
        {description ? (
          <Text as="p" color="secondary">
            {description}
          </Text>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}

export function scrollToSettingsTarget(
  targetId: string,
  { highlight = true }: { readonly highlight?: boolean } = {},
): boolean {
  const target = document.getElementById(targetId);
  if (!target) return false;
  scrollAndFocusSettingsTarget(target, highlight);
  return true;
}
