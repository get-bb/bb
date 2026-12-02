import { Text } from "@astryxdesign/core/Text";
import type { ReactNode } from "react";

import { APP_DISPLAY_NAME } from "../../branding";
import { StandalonePage } from "~/components/common/StandalonePage";

export function AuthSurfaceShell({ children }: { readonly children: ReactNode }) {
  return (
    <StandalonePage
      tone="brand"
      masthead={
        <header className="border-b border-border px-6 py-3 sm:px-8">
          <Text type="label" weight="semibold">
            {APP_DISPLAY_NAME}
          </Text>
        </header>
      }
    >
      {children}
    </StandalonePage>
  );
}
