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
  Text,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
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

function MenuEntryView({
  entry,
  onPick,
}: {
  entry: ChromeMenuEntry;
  onPick(entryId: string): void;
}) {
  if (entry.children !== undefined) {
    return (
      <Menu
        label={entry.label}
        {...(entry.symbol === undefined ? {} : { systemImage: entry.symbol })}
        modifiers={entry.disabled ? [disabled(true)] : []}
      >
        {entry.children.map((child) => (
          <Button
            key={child.id}
            label={child.label}
            {...(child.selected
              ? { systemImage: symbolName("checkmark") }
              : child.symbol === undefined
                ? {}
                : { systemImage: symbolName(child.symbol) })}
            onPress={() => onPick(child.id)}
            modifiers={child.disabled ? [disabled(true)] : []}
          />
        ))}
      </Menu>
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
      modifiers={entry.disabled ? [disabled(true)] : []}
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
  const label = accessibilityLabel(item.label);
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
            label,
            accessibilityAddTraits(["isButton"]),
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
            label,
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
