import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { MarketplacesSettingsSection } from "@/components/settings/MarketplacesSettingsSection";
import {
  SettingsStoryChrome,
  type SettingsStoryRoute,
  useSettingsStoryRoute,
} from "../../.ladle/story-settings-chrome";
import {
  SettingsStoryFixtures,
  SettingsUpdatesStory,
} from "../../.ladle/settings-story-fixtures";

export default {
  title: "settings/Settings",
};

function SettingsStoryContent({ route }: { route: SettingsStoryRoute }) {
  if (route.kind === "machine" || route.kind === "project") return null;

  switch (route.id) {
    case "updates":
      return <SettingsUpdatesStory />;
    case "marketplaces":
      return <MarketplacesSettingsSection />;
    default:
      return null;
  }
}

export function FullPage() {
  const navigate = useNavigate();
  const route = useSettingsStoryRoute();
  const initializedFromStoryPath = useRef(false);
  useEffect(() => {
    if (initializedFromStoryPath.current) return;
    initializedFromStoryPath.current = true;
    const storyPath =
      new URLSearchParams(window.location.hash.slice(1)).get("settingsPath") ??
      new URLSearchParams(window.location.search).get("settingsPath");
    if (storyPath?.startsWith("/settings") === true) {
      void navigate(storyPath, { replace: true });
    }
  }, [navigate]);

  return (
    <SettingsStoryFixtures>
      <SettingsStoryChrome contentOwnsPageShell={route.kind !== "section"}>
        <SettingsStoryContent route={route} />
      </SettingsStoryChrome>
    </SettingsStoryFixtures>
  );
}
