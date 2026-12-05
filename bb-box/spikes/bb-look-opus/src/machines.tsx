/**
 * Machines: the computers threads run commands on, as BB's Settings, Machines. An app with no
 * sidebar of its own: the rail, then its view, as BB with its sidebar closed.
 */
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Icons } from "./icons.tsx";
import { CardBox, Main, Note, Section, Setting, Workspace } from "./shell.tsx";

const menu = [
  { label: "Rename", onClick: () => {} },
  { label: "Remove", onClick: () => {} },
];

export function MachinesPage() {
  return (
    <Workspace open="machines">
      <Main title="Machines" strong>
        <div className="bbl-scroll">
          <div className="bbl-column">
            <Section
              title="Computers"
              end={
                <Button label="Add a computer" icon={<Icons.add />} size="sm" />
              }
            >
              <Note title="Where threads run">
                A thread runs commands on a computer as the user its program was
                started by, and can read and change whatever that user can.
                Sharing a computer shares what is on it.
              </Note>
              <CardBox>
                <Setting
                  start={<Icons.server />}
                  title={
                    <>
                      <span>server</span>
                      <Badge variant="neutral" label="this one" />
                    </>
                  }
                  strong
                  description={
                    <span className="bbl-meta">
                      <span className="bbl-meta-dot">Online</span>
                      <span>Linux</span>
                      <span>home /root</span>
                      <span>Shared with everyone</span>
                    </span>
                  }
                  end={
                    <MoreMenu
                      size="sm"
                      label="More actions for server"
                      items={menu}
                    />
                  }
                />
              </CardBox>
              <CardBox>
                <Setting
                  start={<Icons.laptop />}
                  title="ada-macbook"
                  strong
                  description={
                    <span className="bbl-meta">
                      <span className="bbl-meta-dot">Online</span>
                      <span>macOS</span>
                      <span>home /Users/ada</span>
                      <span data-tone="warning">Only you</span>
                    </span>
                  }
                  end={
                    <>
                      <Button label="Share" size="sm" />
                      <MoreMenu
                        size="sm"
                        label="More actions for ada-macbook"
                        items={menu}
                      />
                    </>
                  }
                />
              </CardBox>
              <CardBox>
                <Setting
                  start={<Icons.laptop />}
                  title="grace-desktop"
                  strong
                  description={
                    <span className="bbl-meta">
                      <span className="bbl-meta-dot" data-tone="off">
                        Offline
                      </span>
                      <span>Linux</span>
                      <span>Seen 2 hours ago</span>
                    </span>
                  }
                  end={
                    <MoreMenu
                      size="sm"
                      label="More actions for grace-desktop"
                      items={menu}
                    />
                  }
                />
              </CardBox>
            </Section>
            <Section
              title="Connect a computer"
              description="It needs Node.js 20 or newer. Run it as the user whose files threads should work with."
            >
              <CardBox>
                <Setting
                  title="Run this on the computer"
                  description="It prints a link and a code: open the link while signed in and confirm."
                  under={
                    <div className="bbl-copy">
                      <TextInput
                        label="Command"
                        isLabelHidden
                        isReadOnly
                        size="sm"
                        value="curl -fsSL https://box.example.com/open/machines/install.sh | sh"
                        onChange={() => {}}
                      />
                      <Button label="Copy" icon={<Icons.copy />} size="sm" />
                    </div>
                  }
                />
                <Setting
                  title="Pairing code"
                  description="If the link cannot be opened on this device, type the code the computer printed."
                  under={
                    <div className="bbl-copy">
                      <TextInput
                        label="Pairing code"
                        isLabelHidden
                        size="sm"
                        placeholder="ABCD-EFGH"
                        value=""
                        onChange={() => {}}
                      />
                      <Button label="Continue" variant="primary" size="sm" />
                    </div>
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
