# The bb mobile app's native shell

In the bb mobile app, bb runs inside a native shell. Plugins reach the shell
through two exports from `@get-bb/plugin-sdk/app`. They use the same reader as
bb's own haptics and safe-area handling, so never read `window.bb.native`
yourself.

## `experimental_getNativeShell()`

Returns `ExperimentalNativeShell | null`. It is null in a browser, in bb
Desktop, and when the app's bridge is unusable. It is a plain function, so you
can call it from handlers, content scripts, and command callbacks.

- `platform` (`ios` | `android`) and `appVersion`.
- `has("haptic" | "share" | "safe-area")`. An older app can lack any
  capability, and every method checks its capability first.
- `haptic(kind)` plays `selection`, `impact-light`, `impact-medium`,
  `impact-heavy`, `success`, `warning`, or `error`. Without `haptic` it does
  nothing.
- `share({ title?, text?, url? })` opens the system share sheet and never
  rejects. It needs `text` or an http(s) `url`; `title` holds at most 200
  characters and `text` at most 4000. It resolves to one of:
  - `shared`.
  - `dismissed`, on iOS only: Android always reports `shared`.
  - `unavailable`: no share sheet, nothing opened.
  - `failed`: an invalid payload or an app error.
  - `unknown`: no answer within 10 seconds; the sheet may still be open.

  Outside the app, fall back to `navigator.share` yourself.

- `safeArea()` returns the current `{ top, right, bottom, left }` in CSS
  pixels.

```tsx
const shell = experimental_getNativeShell();
shell?.haptic("selection");
if (shell?.has("share")) await shell.share({ url: threadUrl });
```

## `experimental_useNativeShellSafeArea()`

Returns the same insets and re-renders when they change, such as on rotation.
It is null outside the app and on an app without the `safe-area` capability.
bb itself sets only the `--bb-safe-area-bottom` CSS variable, so read the other
edges here.

## Testing

`renderSlot` and `mountPluginContentScripts` take an
`experimental_nativeShell` option: `{ platform?, appVersion?, capabilities?,
safeArea?, share? }`. Omit it to test the browser path. The fake shell lasts
until the slot unmounts or the content scripts are disposed.
`inspection.experimental_nativeShellHaptics` and
`inspection.experimental_nativeShellShares` record calls.
`behavior.experimental_setNativeShellSafeArea(insets)` fires a safe-area change.
