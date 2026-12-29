import { Outlet } from "@get-bb/plugin/app";
import { SettingsView } from "../contract";

export default function PeopleSettings() {
  return (
    <Outlet of={SettingsView} slot="pluginPage" props={{ page: "people" }} />
  );
}
