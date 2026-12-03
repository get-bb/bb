import type {
  ActionSheet,
  ChromeItem,
  ChromeMenuEntry,
} from "@bb/mobile-bridge";
import {
  Button,
  ConfirmationDialog,
  Divider,
  Host,
  Image,
  Menu,
  Section,
  Text,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled,
  frame,
  glassEffect,
  menuIndicator,
  menuStyle,
  onTapGesture,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import {
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";
import { Fragment, useRef } from "react";
import { StyleSheet, View } from "react-native";
import type { SFSymbol } from "sf-symbols-typescript";
import type { NativeChromeOverlayProps } from "./native-chrome-types";

export const NATIVE_GLASS_CHROME_SUPPORTED =
  isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

const CHROME_MIN_SIZE = 36;
const CHROME_MAX_SIZE = 44;
const CHROME_SYMBOL_SIZE = 18;

function symbolName(value: string): SFSymbol {
  return value as SFSymbol;
}

function rowModifiers(entry: {
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  return [
    ...(entry.accessibilityLabel === undefined
      ? []
      : [accessibilityLabel(entry.accessibilityLabel)]),
    ...(entry.disabled ? [disabled(true)] : []),
  ];
}

function RowLabel({
  label,
  detail,
  symbol,
}: {
  label: string;
  detail: string;
  symbol: string | undefined;
}) {
  return (
    <>
      {symbol === undefined ? null : <Image systemName={symbolName(symbol)} />}
      <Text>{label}</Text>
      <Text>{detail}</Text>
    </>
  );
}

function ChoiceButton({
  child,
  onPick,
}: {
  child: NonNullable<ChromeMenuEntry["children"]>[number];
  onPick(entryId: string): void;
}) {
  const symbol = child.selected ? "checkmark" : child.symbol;
  return (
    <Button
      label={child.label}
      {...(symbol === undefined ? {} : { systemImage: symbolName(symbol) })}
      onPress={() => onPick(child.id)}
      modifiers={rowModifiers(child)}
    />
  );
}

function MenuEntryView({
  entry,
  onPick,
}: {
  entry: ChromeMenuEntry;
  onPick(entryId: string): void;
}) {
  const children = entry.children;
  if (children !== undefined) {
    const choices = children.map((child) => (
      <ChoiceButton key={child.id} child={child} onPick={onPick} />
    ));
    return (
      <Menu
        label={
          entry.detail === undefined ? (
            entry.label
          ) : (
            <RowLabel
              label={entry.label}
              detail={entry.detail}
              symbol={entry.symbol}
            />
          )
        }
        {...(entry.symbol === undefined || entry.detail !== undefined
          ? {}
          : { systemImage: entry.symbol })}
        modifiers={rowModifiers(entry)}
      >
        {entry.heading === undefined ? (
          choices
        ) : (
          <Section title={entry.heading}>{choices}</Section>
        )}
        {entry.hint === undefined ? null : (
          <Section>
            <Text>{entry.hint}</Text>
          </Section>
        )}
      </Menu>
    );
  }
  if (entry.detail !== undefined) {
    return (
      <Button
        role={entry.destructive ? "destructive" : "default"}
        onPress={() => onPick(entry.id)}
        modifiers={rowModifiers(entry)}
      >
        <RowLabel
          label={entry.label}
          detail={entry.detail}
          symbol={entry.symbol}
        />
      </Button>
    );
  }
  return (
    <Button
      label={entry.label}
      {...(entry.symbol === undefined
        ? {}
        : { systemImage: symbolName(entry.symbol) })}
      role={entry.destructive ? "destructive" : "default"}
      onPress={() => onPick(entry.id)}
      modifiers={rowModifiers(entry)}
    />
  );
}

function ChromeItemView({
  item,
  revision,
  colorScheme,
  onActivate,
}: {
  item: ChromeItem;
  revision: number;
  colorScheme: "light" | "dark";
  onActivate: NativeChromeOverlayProps["onActivate"];
}) {
  const size = Math.min(
    CHROME_MAX_SIZE,
    Math.max(CHROME_MIN_SIZE, item.frame.width, item.frame.height),
  );
  const left = item.frame.x + (item.frame.width - size) / 2;
  const top = item.frame.y + (item.frame.height - size) / 2;
  const faceModifiers = [
    frame({ width: size, height: size }),
    glassEffect({
      glass: { variant: "regular", interactive: false },
      shape: "circle",
    }),
  ];
  const disabledModifiers = item.disabled ? [disabled(true)] : [];
  return (
    <Host
      testID={`native-chrome-${item.id}`}
      colorScheme={colorScheme}
      alignment="center"
      style={[styles.item, { left, top, width: size, height: size }]}
    >
      {item.menu === undefined ? (
        <Image
          systemName={symbolName(item.symbol)}
          size={CHROME_SYMBOL_SIZE}
          modifiers={[
            ...faceModifiers,
            contentShape(shapes.circle()),
            ...(item.disabled
              ? [disabled(true)]
              : [onTapGesture(() => onActivate(revision, item.id))]),
          ]}
        />
      ) : (
        <Menu
          label={
            <Image
              systemName={symbolName(item.symbol)}
              size={CHROME_SYMBOL_SIZE}
              modifiers={faceModifiers}
            />
          }
          modifiers={[
            menuStyle("button"),
            menuIndicator("hidden"),
            buttonStyle("plain"),
            ...disabledModifiers,
          ]}
        >
          {item.menu.map((section, index) => (
            <Fragment key={`section-${String(index)}`}>
              {index > 0 ? <Divider /> : null}
              {section.entries.map((entry) => (
                <MenuEntryView
                  key={entry.id}
                  entry={entry}
                  onPick={(entryId) => onActivate(revision, item.id, entryId)}
                />
              ))}
            </Fragment>
          ))}
        </Menu>
      )}
    </Host>
  );
}

const DISMISS_SETTLE_MS = 150;

function ActionSheetView({
  sheet,
  colorScheme,
  onResult,
}: {
  sheet: ActionSheet;
  colorScheme: "light" | "dark" | undefined;
  onResult: NativeChromeOverlayProps["onActionSheetResult"];
}) {
  const settled = useRef(false);
  const settle = (entryId: string | null) => {
    if (settled.current) return;
    settled.current = true;
    onResult(sheet.id, entryId);
  };
  return (
    <Host
      colorScheme={colorScheme}
      alignment="center"
      style={styles.sheetAnchor}
      pointerEvents="none"
    >
      <ConfirmationDialog
        title={sheet.title ?? ""}
        titleVisibility={sheet.title === undefined ? "hidden" : "visible"}
        isPresented
        onIsPresentedChange={(presented) => {
          if (!presented) setTimeout(() => settle(null), DISMISS_SETTLE_MS);
        }}
      >
        <ConfirmationDialog.Trigger>
          <Divider modifiers={[frame({ width: 1, height: 1 })]} />
        </ConfirmationDialog.Trigger>
        <ConfirmationDialog.Actions>
          {sheet.entries.map((entry) => (
            <Button
              key={entry.id}
              label={entry.label}
              role={entry.destructive ? "destructive" : "default"}
              onPress={() => settle(entry.id)}
              modifiers={entry.disabled ? [disabled(true)] : []}
            />
          ))}
          <Button label="Cancel" role="cancel" />
        </ConfirmationDialog.Actions>
        {sheet.message === undefined ? null : (
          <ConfirmationDialog.Message>
            <Text>{sheet.message}</Text>
          </ConfirmationDialog.Message>
        )}
      </ConfirmationDialog>
    </Host>
  );
}

export function NativeChromeOverlay({
  snapshot,
  actionSheet,
  onActivate,
  onActionSheetResult,
}: NativeChromeOverlayProps) {
  if (!NATIVE_GLASS_CHROME_SUPPORTED) return null;
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <View
        pointerEvents="box-none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={StyleSheet.absoluteFill}
      >
        {snapshot?.items
          .filter((item) => !item.hidden)
          .map((item) => (
            <ChromeItemView
              key={item.id}
              item={item}
              revision={snapshot.revision}
              colorScheme={snapshot.colorScheme}
              onActivate={onActivate}
            />
          ))}
      </View>
      {actionSheet === null ? null : (
        <ActionSheetView
          key={actionSheet.id}
          sheet={actionSheet}
          colorScheme={snapshot?.colorScheme}
          onResult={onActionSheetResult}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { position: "absolute" },
  sheetAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
  },
});
