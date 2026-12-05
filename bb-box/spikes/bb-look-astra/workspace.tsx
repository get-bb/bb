import { useRef, useState, type ReactNode } from "react";
import { CopyLine, Group, ListRow, Row } from "@bb-box/ui";
import { Avatar } from "@astryxdesign/core/Avatar";
import { I, Btn, Field, go, type Glyph } from "./pieces";
function Page({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="resource">
      <h1>{title}</h1>
      <p className="intro">{description}</p>
      {children}
    </div>
  );
}
function Tile({ icon }: { icon: Glyph }) {
  return (
    <span className="tile">
      <I name={icon} size={18} />
    </span>
  );
}
function Status({ text, on }: { text: string; on?: boolean }) {
  return (
    <span className="status">
      <i className={on ? "on" : ""} />
      {text}
    </span>
  );
}
export function Machines() {
  const [pair, setPair] = useState(false);
  return (
    <Page
      title="Computers"
      description="Choose the computers your threads can work on. Commands run as the user who connected each computer."
    >
      <Group list title="Your computers">
        <ListRow
          start={<Tile icon="monitor" />}
          name="studio"
          lines={["Linux / Connected by you"]}
          marks={<span className="pill">Server</span>}
          end={<Status on text="Online" />}
        />
        <ListRow
          start={<Tile icon="machines" />}
          name="field-laptop"
          lines={["macOS / Only you"]}
          end={<Status text="Offline" />}
        />
      </Group>
      <Group list title="Shared with you">
        <ListRow
          start={<Tile icon="server" />}
          name="build-runner"
          lines={["Linux / Shared by Robin Lane"]}
          end={<Status on text="Online" />}
        />
      </Group>
      <Group title="Connect a computer">
        <Row
          title="Run this on the computer"
          description="Open the link it prints to pair the computer with this workspace."
        />
        <div className="under">
          <CopyLine
            label="Install command"
            value="curl -fsSL https://fieldwork.example/install.sh | sh"
          />
        </div>
        <Row
          title="Have a pairing code?"
          description="Use the code printed on the other computer."
          end={<Btn label="Enter code" onClick={() => setPair(!pair)} />}
        />
        {pair && (
          <div className="under">
            <Field label="Pairing code" placeholder="Enter the code" />
          </div>
        )}
      </Group>
    </Page>
  );
}
export function Apps() {
  const file = useRef<HTMLInputElement>(null);
  const [versions, showVersions] = useState("");
  const [archive, set] = useState("");
  return (
    <Page
      title="Apps"
      description="What this workspace runs. Only the owner can install an app or change its version."
    >
      <Group title="Installed" list>
        {(
          [
            ["agents", "Agents", "Run coding threads on your computers.", "3"],
            [
              "machines",
              "Machines",
              "Connect computers and share them with members.",
              "1",
            ],
          ] as const
        ).map(([icon, name, description, version]) => (
          <ListRow
            key={name}
            start={<Tile icon={icon} />}
            name={name}
            lines={[
              description,
              ...(versions === name
                ? [
                    version === "1"
                      ? "Version 1 came with bb box."
                      : "Version 3 is live. Version 2 is available to restore.",
                  ]
                : []),
            ]}
            menu={[
              {
                label: "Versions",
                onClick: () => showVersions(versions === name ? "" : name),
              },
              { label: "Remove", isDisabled: true },
            ]}
            end={
              <span className="row-meta">
                <Status on text="Running" />
                <span className="pill">Version {version}</span>
              </span>
            }
          />
        ))}
      </Group>
      <Group title="Install">
        <Row
          title="Upload an app"
          description="Choose a .tgz archive of an app folder. The app goes live once it starts."
          end={
            <Btn
              label="Choose a file"
              icon="package"
              onClick={() => file.current?.click()}
            />
          }
        />
        <input
          hidden
          ref={file}
          type="file"
          accept=".tgz"
          onChange={(e) => set(e.target.files?.[0]?.name ?? "")}
        />
        {archive && (
          <p className="under">
            {archive} selected. Nothing is uploaded in this mock.
          </p>
        )}
      </Group>
      <div className="note">
        <I name="shield" />
        <p>
          Only install apps you trust. An app’s backend runs as the same user as
          bb box.
        </p>
      </div>
    </Page>
  );
}
export function Settings() {
  return (
    <Page
      title="Sign-in methods"
      description="The ways you sign in to Fieldwork."
    >
      <Group list title="Your account">
        <ListRow
          start={<Avatar name="Ada Lee" size="sm" tooltip={false} />}
          name="Ada Lee"
          lines={["ada@example.org"]}
          end={<span className="pill">Owner</span>}
        />
      </Group>
      <Group list title="Ways in">
        <ListRow
          start={<I name="key" />}
          name="Password"
          lines={["Sign in with your email and password."]}
          end={<Status on text="Set" />}
        />
        <ListRow
          start={<I name="github" />}
          name="GitHub"
          lines={["Use your GitHub account to sign in."]}
          end={<Btn label="Connect GitHub" />}
        />
      </Group>
      <Group title="Workspace">
        <Row
          title="Members"
          description="Manage access and create invitation links."
          end={<Btn label="View members" onClick={() => go("members")} />}
        />
        <Row
          title="Apps"
          description="Install apps and see what is running."
          end={<Btn label="View apps" onClick={() => go("apps")} />}
        />
      </Group>
    </Page>
  );
}
export function Members() {
  const [invited, set] = useState(false);
  return (
    <Page
      title="Members"
      description="Everyone who can open Fieldwork and work in its shared threads."
    >
      <Group title="People" list>
        {[
          ["Ada Lee", "ada", "Owner"],
          ["Robin Lane", "robin", "Member"],
          ["Sam Park", "sam", "Member"],
        ].map(([name, email, role]) => (
          <ListRow
            key={name}
            name={name}
            start={<Avatar name={name} size="sm" tooltip={false} />}
            marks={
              email === "ada" ? <span className="pill">You</span> : undefined
            }
            lines={[email + "@example.org"]}
            end={<span className="role">{role}</span>}
          />
        ))}
      </Group>
      <Group title="Invite">
        <Row
          title="Invitation link"
          description="Whoever opens it can make an account here. Each link works once."
          end={
            <Btn
              label="Create invitation link"
              icon="link"
              onClick={() => set(true)}
            />
          }
        />
        {invited && (
          <div className="under">
            <CopyLine
              label="Example invitation"
              value="https://fieldwork.example/invite/example"
            />
          </div>
        )}
      </Group>
    </Page>
  );
}
export function Account({
  setup,
  theme,
}: {
  setup: boolean;
  theme: ReactNode;
}) {
  return (
    <main className="access">
      <header>
        <div className="wordmark">
          <img src="./bb.svg" alt="bb" />
          box
        </div>
        <span className="grow" />
        {theme}
      </header>
      <div className="access-center">
        <div className="access-card" key={String(setup)}>
          <div className="scope">
            <I name={setup ? "shield" : "folder"} />
            Fieldwork
          </div>
          <h1>
            {setup ? "Create the owner account" : "Sign in to this workspace"}
          </h1>
          <p className="intro">
            {setup
              ? "You’ll own Fieldwork and decide who can join."
              : "Use the account you made when you joined Fieldwork."}
          </p>
          <div className="fields">
            {setup && <Field label="Name" placeholder="Your name" />}
            <Field label="Email" type="email" placeholder="you@example.org" />
            <Field
              label="Password"
              type="password"
              placeholder={setup ? "Choose a password" : "Enter your password"}
            />
          </div>
          <div className="auth-actions">
            <Btn
              primary
              label={setup ? "Create account" : "Sign in"}
              onClick={() => go("thread")}
            />
            <Btn icon="github" label="Continue with GitHub" />
          </div>
        </div>
      </div>
      <footer>
        <span>bb box</span>
        <span className="grow" />
        <a href={setup ? "#sign-in" : "#setup"}>
          {setup ? "Preview sign-in" : "Preview owner setup"}
        </a>
      </footer>
    </main>
  );
}

export function AccessList({ tokens }: { tokens: boolean }) {
  return (
    <Page
      title={tokens ? "Tokens" : "MCP clients"}
      description={
        tokens
          ? "A token acts as its person outside this workspace, from git, a script, or an MCP client."
          : "Clients your members have approved to call this workspace."
      }
    >
      <Group list title={tokens ? "Everyone’s tokens" : "Everyone’s clients"}>
        <ListRow
          name={tokens ? "Release script" : "Studio editor"}
          start={<Tile icon={tokens ? "key" : "link"} />}
          marks={<span className="pill">Yours</span>}
          lines={
            tokens
              ? ["Made Dec 1, last used today, ends Jan 1."]
              : ["Returns to localhost", "Approved Dec 1, last used today."]
          }
          end={<Btn label="End" />}
        />
      </Group>
      <Group title={tokens ? "New" : "Connect"}>
        <Row
          title={tokens ? "Make a token" : "Add a client"}
          description={
            tokens
              ? "It acts as you, with what you may do here, wherever it is used."
              : "Give the client this address. It sends you here to approve it."
          }
          end={tokens ? <Btn label="New token" icon="plus" /> : undefined}
        />
        {!tokens && (
          <div className="under">
            <CopyLine
              label="MCP address"
              value="https://fieldwork.example/mcp"
            />
          </div>
        )}
      </Group>
    </Page>
  );
}
