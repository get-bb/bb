import { useLayoutEffect } from "react";
import { useSetAtom } from "jotai";
import { useLocation } from "react-router-dom";
import { settingsPageTitleAtom } from "@/components/layout/core-page-title";
import { useSettingsPageTitle } from "./settings-page-title";

export default function SettingsPageTitlePublisher() {
  const { pathname, search } = useLocation();
  const title = useSettingsPageTitle(pathname, search);
  const setTitle = useSetAtom(settingsPageTitleAtom);
  const serialized = JSON.stringify(title);
  useLayoutEffect(() => {
    setTitle(JSON.parse(serialized));
  }, [serialized, setTitle]);
  useLayoutEffect(() => () => setTitle(null), [setTitle]);
  return null;
}
