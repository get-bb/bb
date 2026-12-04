# bb SDK: theme

4 methods of `theme`: the app's theme.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## theme.catalog

`args` (optional):

```ts
{
}
```

Returns: `{ dir: string; custom: string[]; plugins: { id: string; pluginId: string; name: string; description: string | null; }[]; active: { themeId: string; customCss: string | null; faviconColor: "default" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink"; resolvedCodeTheme: { d…`

## theme.get

`args` (optional):

```ts
{
}
```

Returns: `{ themeId: string; customCss: string | null; faviconColor: "default" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink"; resolvedCodeTheme: { dark: string; light: string; files: Record<string, JsonObject>; }; }`

## theme.resolve

`args`:

```ts
{
  themeId: string;
}
```

Returns: `{ themeId: string; customCss: string | null; faviconColor: "default" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink"; resolvedCodeTheme: { dark: string; light: string; files: Record<string, JsonObject>; }; }`

## theme.set

`themeId`:

```ts
string;
```

Returns: `{ themeId: string; customCss: string | null; faviconColor: "default" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink"; resolvedCodeTheme: { dark: string; light: string; files: Record<string, JsonObject>; }; }`

## Types named above

### ThemeCatalogArgs

```ts
{
}
```

### ThemeGetArgs

```ts
{
}
```

### ThemeResolveArgs

```ts
{
  themeId: string;
}
```
