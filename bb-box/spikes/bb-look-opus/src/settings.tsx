/**
 * bb box's own Settings, as BB's: a sidebar of pages, a 48px header, one column of sections.
 * Members (people and invitations) and Apps (BB's installed plugins, as a grid of cards).
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Icons } from "./icons.tsx";
import {
  BackForward,
  CardBox,
  Main,
  Section,
  Setting,
  Sidebar,
  SidebarLabel,
  SidebarRow,
  Workspace,
} from "./shell.tsx";

type Page = "members" | "apps";

function SettingsSidebar({ open }: { readonly open: Page }) {
  return (
    <Sidebar
      top={
        <>
          <SidebarRow icon={<Icons.search />} label="Search" search />
          <BackForward />
        </>
      }
    >
      <SidebarRow
        icon={<Icons.members />}
        label="Members"
        current={open === "members"}
      />
      <SidebarRow
        icon={<Icons.apps />}
        label="Apps"
        current={open === "apps"}
      />
      <SidebarRow icon={<Icons.github />} label="Sign-in" />
      <SidebarRow icon={<Icons.key />} label="Tokens" />
      <SidebarRow icon={<Icons.mcp />} label="MCP clients" />
      <SidebarLabel>Apps</SidebarLabel>
      <SidebarRow icon={<Icons.agents />} label="Agents" />
      <SidebarRow icon={<Icons.machines />} label="Machines" />
    </Sidebar>
  );
}

const people = [
  { name: "Ada Lovelace", email: "ada@example.com", role: "Owner", you: true },
  {
    name: "Grace Hopper",
    email: "grace@example.com",
    role: "Member",
    you: false,
  },
  {
    name: "Linus Pauling",
    email: "linus@example.com",
    role: "Member",
    you: false,
  },
];

export function MembersPage() {
  return (
    <Workspace open="settings">
      <SettingsSidebar open="members" />
      <Main title="Settings" strong>
        <div className="bbl-scroll">
          <div className="bbl-column">
            <Section
              title="People"
              description="Everyone in Ada's workspace. Removing someone ends everything they have open."
            >
              <CardBox>
                {people.map((person) => (
                  <Setting
                    key={person.email}
                    start={
                      <Avatar name={person.name} size={24} tooltip={false} />
                    }
                    title={
                      <>
                        <span>{person.name}</span>
                        {person.you && <Badge variant="neutral" label="You" />}
                      </>
                    }
                    strong
                    description={person.email}
                    end={
                      person.you ? (
                        <span className="bbl-setting-description">
                          {person.role}
                        </span>
                      ) : (
                        <>
                          <span className="bbl-setting-description">
                            {person.role}
                          </span>
                          <MoreMenu
                            size="sm"
                            label={`More actions for ${person.name}`}
                            items={[{ label: "Remove", onClick: () => {} }]}
                          />
                        </>
                      )
                    }
                  />
                ))}
              </CardBox>
            </Section>
            <Section
              title="Invite"
              end={<Button label="Create an invitation link" size="sm" />}
            >
              <CardBox>
                <Setting
                  title="Invitation link"
                  description="Whoever opens it can make an account here. It works once."
                  under={
                    <div className="bbl-copy">
                      <TextInput
                        label="Invitation link"
                        isLabelHidden
                        isReadOnly
                        size="sm"
                        value="https://box.example.com/join/Fq3t-9xkPz2mW"
                        onChange={() => {}}
                      />
                      <Button label="Copy" icon={<Icons.copy />} size="sm" />
                    </div>
                  }
                />
                <Setting
                  title="Sign in with GitHub"
                  description="People you invite may use GitHub in place of a password."
                  end={
                    <Switch
                      label="Sign in with GitHub"
                      isLabelHidden
                      value
                      onChange={() => {}}
                    />
                  }
                />
              </CardBox>
            </Section>
          </div>
        </div>
      </Main>
    </Workspace>
  );
}

const apps = [
  {
    name: "Agents",
    icon: <Icons.agents />,
    text: "A coding agent on the server. Its threads are shared by everyone in the workspace.",
    version: "Version 4, came with bb box",
    mark: "Uses every API",
  },
  {
    name: "Machines",
    icon: <Icons.machines />,
    text: "The computers threads run commands on, the server's own among them.",
    version: "Version 2, came with bb box",
    mark: undefined,
  },
  {
    name: "Notes",
    icon: "N",
    text: "Shared notes for the team and its agents, with an API for each note.",
    version: "Version 7, uploaded by Ada",
    mark: undefined,
  },
];

export function AppsPage() {
  return (
    <Workspace open="settings">
      <SettingsSidebar open="apps" />
      <Main title="Settings" strong>
        <div className="bbl-scroll">
          <div className="bbl-column" data-wide="">
            <Section
              title="Apps"
              description="What this workspace runs. Only you can see and change this."
            >
              <div className="bbl-toolbar">
                <TextInput
                  label="Search apps"
                  isLabelHidden
                  size="sm"
                  placeholder="Search apps..."
                  value=""
                  onChange={() => {}}
                />
                <Button
                  label="Upload an app"
                  icon={<Icons.upload />}
                  size="sm"
                  variant="primary"
                />
              </div>
              <div className="bbl-grid">
                {apps.map((app) => (
                  <div className="bbl-app-card" key={app.name}>
                    <div className="bbl-app-head">
                      <span className="bbl-app-icon">{app.icon}</span>
                      <span>{app.name}</span>
                      <MoreMenu
                        size="sm"
                        label={`More actions for ${app.name}`}
                        items={[
                          { label: "Versions", onClick: () => {} },
                          { label: "Remove", onClick: () => {} },
                        ]}
                      />
                    </div>
                    <div className="bbl-app-text">{app.text}</div>
                    <div className="bbl-app-foot">
                      <span>{app.version}</span>
                      {app.mark !== undefined && (
                        <Badge variant="neutral" label={app.mark} />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Section>
            <Section
              title="Removed"
              description="Its data is kept until you delete it. Install it again to pick up where it was."
            >
              <div className="bbl-grid">
                <div className="bbl-app-card" data-removed="">
                  <div className="bbl-app-head">
                    <span className="bbl-app-icon">H</span>
                    <span>Hello</span>
                  </div>
                  <div className="bbl-app-text">
                    The smallest app: one page and one API.
                  </div>
                  <div className="bbl-app-foot">
                    <span>Removed by Ada yesterday</span>
                    <Button label="Install again" size="sm" />
                  </div>
                </div>
              </div>
            </Section>
          </div>
        </div>
      </Main>
    </Workspace>
  );
}
