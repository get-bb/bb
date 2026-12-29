import {
  experimental_useActiveComposer,
  useComposer as useNative,
  useComposers as useAllNative,
} from "@get-bb/plugin-sdk/app";
import { composerApi } from "@get-bb/plugin-sdk/internal/composer-handle";
import type { ComposerApi } from "@get-bb/plugin-sdk/internal/graph-types";
import { useMemo } from "react";

/**
 * The composer that this component belongs to: the one it is shown in, or the one
 * of the thread or page around it. The component renders again when a value it
 * read changes.
 */
export function useComposer(): ComposerApi {
  return composerApi(useNative());
}

/** Every composer on the page. */
export function useComposers(): readonly ComposerApi[] {
  const all = useAllNative();
  return useMemo(() => all.map(composerApi), [all]);
}

/** The composer that the person is using, or null. */
export function useActiveComposer(): ComposerApi | null {
  const native = experimental_useActiveComposer();
  return native && composerApi(native);
}
