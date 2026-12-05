import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { UiProvider } from "@bb-box/ui";
import { I, IB, SideLink, go } from "./pieces";
import { Agents, ThreadList } from "./agents";
import {
  Account,
  Apps,
  Machines,
  Members,
  Settings,
  AccessList,
} from "./workspace";
import "./astra.css";

const pages = [
  "new",
  "thread",
  "machines",
  "apps",
  "settings",
  "members",
  "tokens",
  "clients",
  "sign-in",
  "setup",
];
function route() {
  const id = location.hash.slice(1);
  return pages.includes(id) ? id : "thread";
}
function App() {
  const [page, setPage] = useState(route);
  const [dark, setDark] = useState(() => {
    const value = new URLSearchParams(location.search).get("theme");
    return value
      ? value === "dark"
      : matchMedia("(prefers-color-scheme:dark)").matches;
  });
  const [sidebar, setSidebar] = useState(() => innerWidth >= 768);
  useEffect(() => {
    const changed = () => {
      setPage(route());
      if (innerWidth < 768) setSidebar(false);
    };
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  const theme = () => {
    const u = new URL(location.href);
    u.searchParams.set("theme", dark ? "light" : "dark");
    history.replaceState(null, "", u);
    setDark(!dark);
  };
  const themeSwitch = (
    <IB
      icon={dark ? "sun" : "moon"}
      label={dark ? "Use light appearance" : "Use dark appearance"}
      onClick={theme}
    />
  );
  const agents = page === "thread" || page === "new";
  const account = page === "sign-in" || page === "setup";
  const settings = [
    "settings",
    "members",
    "apps",
    "tokens",
    "clients",
  ].includes(page);
  return (
    <UiProvider mode={dark ? "dark" : "light"}>
      {account ? (
        <Account setup={page === "setup"} theme={themeSwitch} />
      ) : (
        <div className="shell">
          <nav className="rail" aria-label="Apps">
            <IB
              label="Toggle sidebar"
              icon="pane"
              onClick={() => setSidebar(!sidebar)}
            />
            <div className="rail-apps">
              <IB
                icon="agents"
                label="Agents"
                active={agents}
                onClick={() => go("thread")}
              />
              <IB
                icon="machines"
                label="Machines"
                active={page === "machines"}
                onClick={() => go("machines")}
              />
            </div>
            <div className="grow" />
            {themeSwitch}
            <IB
              icon="settings"
              label="Workspace settings"
              active={settings}
              onClick={() => go("settings")}
            />
            <a
              className="person"
              href="#sign-in"
              title="Preview sign-in"
              aria-label="Preview sign-in"
            >
              AL
            </a>
          </nav>
          {sidebar && (
            <aside className="sidebar">
              <div className="side-head">
                {agents ? (
                  <a href="#new">
                    <I name="plus" />
                    New thread
                  </a>
                ) : (
                  <a href="#thread">
                    <I name="left" />
                    Back to Agents
                  </a>
                )}
                <span className="grow" />
                <IB icon="left" label="Back" onClick={() => history.back()} />
                <IB
                  icon="right"
                  label="Forward"
                  onClick={() => history.forward()}
                />
              </div>
              {agents ? (
                <ThreadList current={page} />
              ) : (
                <div className="side-content">
                  <h3>{settings ? "Settings" : "Machines"}</h3>
                  {settings ? (
                    <>
                      <SideLink
                        label="Sign-in methods"
                        icon="key"
                        to="settings"
                        selected={page === "settings"}
                      />
                      <SideLink
                        label="Members"
                        icon="people"
                        to="members"
                        selected={page === "members"}
                      />
                      <SideLink
                        label="Tokens"
                        icon="key"
                        to="tokens"
                        selected={page === "tokens"}
                      />
                      <SideLink
                        label="MCP clients"
                        icon="link"
                        to="clients"
                        selected={page === "clients"}
                      />
                      <SideLink
                        label="Apps"
                        icon="apps"
                        to="apps"
                        selected={page === "apps"}
                      />
                    </>
                  ) : (
                    <SideLink
                      label="Computers"
                      icon="machines"
                      to="machines"
                      selected
                    />
                  )}
                </div>
              )}
              <div className="side-foot">
                <I name="folder" />
                Fieldwork
                <span className="grow" />
                <span className="pill">
                  {agents ? "Agents" : settings ? "Settings" : "Machines"}
                </span>
              </div>
            </aside>
          )}
          <main className="pane">
            <header className="bar">
              <span>
                {agents
                  ? page === "new"
                    ? "New thread"
                    : "Keep machine names after reconnect"
                  : settings
                    ? "Settings"
                    : "Machines"}
              </span>
              {page === "thread" && <I name="more" />}
              <span className="grow" />
              {agents && <I name="pane" />}
            </header>
            {agents ? (
              <Agents fresh={page === "new"} />
            ) : (
              <div className="page-scroll">
                {page === "machines" ? (
                  <Machines />
                ) : page === "apps" ? (
                  <Apps />
                ) : page === "members" ? (
                  <Members />
                ) : page === "tokens" || page === "clients" ? (
                  <AccessList tokens={page === "tokens"} />
                ) : (
                  <Settings />
                )}
              </div>
            )}
          </main>
        </div>
      )}
    </UiProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
