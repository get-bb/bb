import { defineService, local } from "@get-bb/plugin";

export interface BackAction {
  title: string;
  backLabel: string;
  onBack: () => void;
  onVisibleChange: (visible: boolean) => void;
}

export const NavigationHeader = defineService(
  "navigation/header",
  { showBack: local<(action: BackAction) => () => void>() },
  { on: "app" },
);
