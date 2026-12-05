/**
 * The mockups: one page, a screen per hash (#/agents/thread), light or dark by `?mode=`.
 * README.md lists them and how they were captured.
 */
import { Theme } from "@astryxdesign/core/theme";
import { createRoot } from "react-dom/client";
import { useEffect, useState, type ReactNode } from "react";
import { AgentsHome, AgentsSettings, AgentsThread } from "./agents.tsx";
import { bbTheme } from "./bbTheme.ts";
import { SetupPage, SignInPage } from "./entry.tsx";
import { HomePage, HomeSearch } from "./home.tsx";
import { MachinesPage } from "./machines.tsx";
import { AppsPage, MembersPage } from "./settings.tsx";
import "./bb-look.css";

export const screens: Record<string, { title: string; page: () => ReactNode }> =
  {
    home: { title: "Home", page: () => <HomePage /> },
    "home/search": { title: "Home: search, open", page: HomeSearch },
    "agents/thread": {
      title: "Agents: a thread",
      page: () => <AgentsThread />,
    },
    "agents/archived": {
      title: "Agents: the Archived shelf open",
      page: () => <AgentsThread archivedOpen />,
    },
    "agents/new": { title: "Agents: a new thread", page: AgentsHome },
    "agents/settings": { title: "Agents: its settings", page: AgentsSettings },
    machines: { title: "Machines", page: MachinesPage },
    "settings/members": { title: "Settings: members", page: MembersPage },
    "settings/apps": { title: "Settings: apps", page: AppsPage },
    "sign-in": { title: "Sign in", page: SignInPage },
    setup: { title: "Setup: the owner's account", page: SetupPage },
  };

const hashScreen = () => location.hash.replace(/^#\/?/, "");

function Index() {
  return (
    <main className="bbl-index">
      <h1 className="bbl-section-title">bb box in the look of BB</h1>
      <ul>
        {Object.entries(screens).map(([id, screen]) => (
          <li key={id}>
            <a href={`#/${id}`}>{screen.title}</a> (
            <a href={`?mode=dark#/${id}`}>dark</a>)
          </li>
        ))}
      </ul>
    </main>
  );
}

function Mockups() {
  const [screen, setScreen] = useState(hashScreen);
  useEffect(() => {
    const changed = () => setScreen(hashScreen());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const mode =
    new URLSearchParams(location.search).get("mode") === "dark"
      ? "dark"
      : "light";
  const Page = screens[screen]?.page;
  return (
    <Theme theme={bbTheme} mode={mode}>
      {Page === undefined ? <Index /> : <Page />}
    </Theme>
  );
}

createRoot(document.getElementById("root")!).render(<Mockups />);
