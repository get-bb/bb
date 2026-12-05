/**
 * Home: where the rail's mark leads, and where bb box opens. The workspace's name, its search
 * (Ctrl K from anywhere), the apps to open, and what changed lately across them. No sidebar: as
 * Machines, the rail then the view.
 */
import { apps } from "./data.ts";
import { Icons } from "./icons.tsx";
import { appIcon, SearchField } from "./search.tsx";
import { ThreadStatusSlot } from "./status.tsx";
import {
  CardBox,
  Main,
  Section,
  Setting,
  Workspace,
  workspaceName,
} from "./shell.tsx";

const recent = [
  {
    app: "agents" as const,
    title: "Restyle the shell like BB",
    line: "Agents, Ada, 2 min ago",
    href: "#/agents/thread",
    status: "runtime" as const,
  },
  {
    app: "agents" as const,
    title: "Fix the flaky checkout test",
    line: "Agents, Grace, 6 min ago",
    href: "#/agents/thread",
    status: "waiting-for-input" as const,
  },
  {
    app: "notes" as const,
    title: "Release checklist",
    line: "Notes, Linus, 1 h ago",
    href: "#/home",
  },
  {
    app: "machines" as const,
    title: "grace-desktop went offline",
    line: "Machines, 2 h ago",
    href: "#/machines",
  },
];

export function HomePage({
  search,
}: {
  readonly search?: boolean | undefined;
}) {
  return (
    <Workspace open="home" search={search}>
      <Main>
        <div className="bbl-scroll">
          <div className="bbl-column bbl-home-page">
            <div className="bbl-home-head">
              <span className="bbl-home-mark" aria-hidden>
                A
              </span>
              <div>
                <h1 className="bbl-home-title">{workspaceName}</h1>
                <p className="bbl-section-description">
                  3 people, 3 apps, 2 computers online
                </p>
              </div>
            </div>
            <SearchField />
            <Section
              title="Apps"
              end={
                <a className="bbl-quiet-link" href="#/settings/apps">
                  Manage apps
                </a>
              }
            >
              <div className="bbl-grid">
                {apps.map((app) => (
                  <a
                    className="bbl-app-card bbl-app-link"
                    href={app.href}
                    key={app.key}
                  >
                    <div className="bbl-app-head">
                      <span className="bbl-app-icon">{appIcon(app.key)}</span>
                      <span>{app.name}</span>
                    </div>
                    <div className="bbl-app-text">{app.text}</div>
                    <div className="bbl-app-foot">
                      <span>{app.status}</span>
                    </div>
                  </a>
                ))}
              </div>
            </Section>
            <Section title="Recent">
              <CardBox>
                {recent.map((item) => (
                  <a className="bbl-recent" href={item.href} key={item.title}>
                    <Setting
                      start={appIcon(item.app)}
                      title={item.title}
                      strong
                      description={item.line}
                      end={
                        "status" in item ? (
                          <ThreadStatusSlot indicator={item.status} />
                        ) : (
                          <Icons.forward />
                        )
                      }
                    />
                  </a>
                ))}
              </CardBox>
            </Section>
          </div>
        </div>
      </Main>
    </Workspace>
  );
}

/** Home with the search open; its shot types "mac" (an app, threads and a computer found). */
export function HomeSearch() {
  return <HomePage search />;
}
