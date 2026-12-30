import type { ReactNode } from "react";
import {
  ComposerRendererHostProvider,
  type TypeaheadConfig,
} from "@/components/promptbox/ComposerBox";
import { PluginContext } from "@/components/plugin/plugin-context";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import { COMPOSER_PLUGIN_ID } from "@/test/fixtures/composer-plugin";
import { testTypeaheadConfig } from "@/test/fixtures/composer-search";
import { useComposerDraftFixture } from "@/test/fixtures/composer-draft";

export function ComposerRendererTestHost({
  children,
  typeahead = testTypeaheadConfig(),
}: {
  children: ReactNode;
  typeahead?: TypeaheadConfig;
}) {
  installPluginRuntime();
  const draft = useComposerDraftFixture();
  return (
    <ComposerRendererHostProvider
      surface="thread"
      draft={draft}
      onSubmit={() => {}}
      mentionMenuPlacement="top"
      typeahead={typeahead}
    >
      <PluginContext.Provider value={COMPOSER_PLUGIN_ID}>
        {children}
      </PluginContext.Provider>
    </ComposerRendererHostProvider>
  );
}
