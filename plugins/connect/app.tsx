import { Device, Ui, Navigate, Shell } from "@get-bb/plugin";
import { SetupGuide } from "@get-bb/plugin/bb-only";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/ui";
import { AccountSetup } from "bb-plugin-bb-account/src/contract.js";
import { Connect } from "./src/contract.js";

const loadSections = () => import("./sections.js");

const ConnectSettingsSection = lazy(() =>
  loadSections().then((module) => ({
    default: module.ConnectSettingsSection,
  })),
);

const MobilePairingSection = lazy(() =>
  loadSections().then((module) => ({
    default: module.MobilePairingSection,
  })),
);

const ConnectSetupGuideSection = lazy(() =>
  loadSections().then((module) => ({
    default: module.ConnectSetupGuideSection,
  })),
);

export default definePlugin({
  inject: [Device, Ui, AccountSetup, Connect, Navigate, SetupGuide, Shell],
  apply(ctx) {
    ctx.shell.settingsSection.add({
      id: "remote-access",
      description:
        "Use this bb from any device, anywhere — powered by getbb.app.",
      component: ConnectSettingsSection,
    });
    ctx.shell.settingsSection.add({
      id: "mobile-pairing",
      page: "mobile",
      component: MobilePairingSection,
    });
    ctx.setupGuide.section.add({
      id: "remote-access",
      component: ConnectSetupGuideSection,
    });
  },
});
