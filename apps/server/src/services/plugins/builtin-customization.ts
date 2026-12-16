import { z } from "zod";
import { appThemeSchema, appThemeSelectionSchema } from "@bb/domain";
import { themeCatalogResponseSchema } from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Themes,
  ThemeSelection,
  Guide,
  type Theme,
  type ThemeCatalog,
} from "@get-bb/plugin/customization";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = appThemeSelectionSchema.shape.themeId;
const options = appThemeSelectionSchema.omit({ themeId: true }).strict();
const update = z.tuple([id, options.optional()]);
const chapterInput = z.tuple([z.string().optional()]);
const theme: z.ZodType<Theme> = appThemeSchema;
const catalog: z.ZodType<ThemeCatalog> = themeCatalogResponseSchema;
type Customization = Pick<PluginBbSdk, "theme" | "guide">;
export function builtinCustomization(
  api: (caller: ServiceCaller) => Customization,
) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(Themes), {
      get: read(
        z.tuple([]),
        (sdk, _, signal) => sdk.theme.get({ signal }),
        theme,
      ),
      resolve: read(
        z.tuple([id]),
        (sdk, [themeId], signal) => sdk.theme.resolve({ themeId, signal }),
        theme,
      ),
      catalog: read(
        z.tuple([]),
        (sdk, _, signal) => sdk.theme.catalog({ signal }),
        catalog,
      ),
    }),
    builtinSource(describeService(ThemeSelection), {
      async set(caller, ...args) {
        const [themeId, input] = update.parse(args);
        const faviconColor =
          input?.faviconColor ??
          (await api(caller).theme.get({ signal: caller.signal })).faviconColor;
        return theme.parse(
          await api(caller).theme.set({ themeId, faviconColor }),
        );
      },
    }),
    builtinSource(describeService(Guide), {
      render(caller, ...args) {
        const [chapter] = chapterInput.parse(args);
        return api(caller).guide.render({ chapter });
      },
    }),
  ];
}
