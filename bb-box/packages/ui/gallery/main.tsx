/**
 * Every piece of @bb-box/ui at once, under bb box's theme: an app's screen as the approved design
 * draws one (spikes/bb-look-opus), made only of this package's pieces and Astryx's components.
 * For a person building a page (`pnpm gallery` in packages/ui, then `?mode=dark` for dark),
 * and for the pieces' browser test (test/pieces.test.ts).
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Switch } from "@astryxdesign/core/Switch";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  BubbleChatIcon,
  LaptopIcon,
  MoreHorizontalIcon,
  PlusSignCircleIcon,
  ServerStack01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AppCard,
  Card,
  CardGrid,
  Column,
  CopyLine,
  Group,
  ListRow,
  Mark,
  MetaDot,
  MetaLine,
  Note,
  Rail,
  RailEntry,
  RailGroup,
  RailMark,
  Row,
  Section,
  Shelf,
  Sidebar,
  SidebarLayout,
  SidebarLink,
  SidebarSection,
  type ThreadIndicator,
  threadIndicatorLabels,
  UiProvider,
  View,
  ViewHeader,
  WorkspaceFoot,
} from "../src/index.ts";

const icon = (glyph: IconSvgElement, size = 16) => (
  <HugeiconsIcon icon={glyph} size={size} className="bbx-icon" aria-hidden />
);

/** One thread per state BB draws, in BB's order, then one with none. */
const threads: ReadonlyArray<readonly [string, ThreadIndicator]> = [
  ...(Object.keys(threadIndicatorLabels) as ThreadIndicator[]).map(
    (indicator) => [`A thread: ${indicator}`, indicator] as const,
  ),
  ["Explain the upload limits", "none"],
];

function Gallery() {
  const [open, setOpen] = useState(threads[0]![0]);
  const [on, setOn] = useState(true);
  return (
    <div style={{ display: "flex", height: "100%" }}>
      <Rail label="Apps">
        <RailMark label="Home" href="#home">
          bb
        </RailMark>
        <RailGroup grow>
          <RailEntry
            label="Agents"
            href="#agents"
            current
            icon={icon(BubbleChatIcon)}
          />
          <RailEntry
            label="Machines"
            href="#machines"
            icon={icon(LaptopIcon)}
          />
        </RailGroup>
        <RailGroup>
          <RailEntry
            label="Settings"
            href="#settings"
            icon={icon(Settings01Icon)}
          />
          <Avatar name="Ada Lovelace" size={24} tooltip={false} />
        </RailGroup>
      </Rail>
      <SidebarLayout
        sidebar={
          <Sidebar
            label="Threads"
            top={
              <SidebarLink
                label="New thread"
                icon={icon(PlusSignCircleIcon)}
                onClick={() => setOpen("")}
              />
            }
            pinned={
              <Shelf label="Archived" count={2} data-shelf="">
                <SidebarLink label="Try pi 1.8.0" meta="Mar 3" href="#a" />
                <SidebarLink label="All archived threads" quiet href="#all" />
              </Shelf>
            }
            foot={
              <WorkspaceFoot
                workspace="Ada's workspace"
                app="Agents"
                href="#agents-settings"
              />
            }
          >
            <SidebarSection label="Today">
              {threads.slice(0, 7).map(([title, status]) => (
                <SidebarLink
                  key={title}
                  label={title}
                  status={status}
                  current={open === title}
                  onClick={() => setOpen(title)}
                  data-thread={status}
                />
              ))}
            </SidebarSection>
            <SidebarSection label="Earlier">
              {threads.slice(7).map(([title, status]) => (
                <SidebarLink
                  key={title}
                  label={title}
                  status={status}
                  current={open === title}
                  onClick={() => setOpen(title)}
                  data-thread={status}
                />
              ))}
            </SidebarSection>
          </Sidebar>
        }
      >
        <View
          header={
            <ViewHeader
              title="Machines"
              strong
              end={
                <IconButton
                  label="More"
                  variant="ghost"
                  size="sm"
                  icon={icon(MoreHorizontalIcon)}
                />
              }
            />
          }
        >
          <Column>
            <Section
              title="Computers"
              end={
                <Button label="Add a computer" size="sm" variant="secondary" />
              }
            >
              <Note title="Where threads run">
                A thread runs commands on a computer as the user its program was
                started by.
              </Note>
              <Card data-card="">
                <Row
                  start={icon(ServerStack01Icon)}
                  title={
                    <>
                      server <Mark>this one</Mark>
                    </>
                  }
                  strong
                  description={
                    <MetaLine>
                      <MetaDot>Online</MetaDot>
                      <span>Linux</span>
                      <span>home /root</span>
                    </MetaLine>
                  }
                  end={<Button label="Share" size="sm" variant="secondary" />}
                />
                <Row
                  start={icon(LaptopIcon)}
                  title="grace-desktop"
                  strong
                  description={
                    <MetaLine>
                      <MetaDot tone="off">Offline</MetaDot>
                      <span>Seen 2 hours ago</span>
                    </MetaLine>
                  }
                />
              </Card>
            </Section>
            <Section
              title="Invite"
              description="Whoever opens a link can make an account here."
            >
              <Card>
                <Row
                  title="Invitation link"
                  description="It works once."
                  under={
                    <CopyLine
                      label="Invitation link"
                      value="https://box.example.com/join/Fq3t"
                    />
                  }
                />
                <Row
                  title="Sign in with GitHub"
                  description="People you invite may use GitHub."
                  end={
                    <Switch
                      label="Sign in with GitHub"
                      isLabelHidden
                      value={on}
                      onChange={setOn}
                    />
                  }
                />
                <Row
                  title="Name"
                  under={<TextInput label="Name" isLabelHidden value="Ada" />}
                />
              </Card>
              <Group title="People" list>
                <ListRow
                  name="Ada Lovelace"
                  start={<Avatar name="Ada Lovelace" size="sm" />}
                  marks={<Mark>Owner</Mark>}
                  lines={["ada@example.com"]}
                />
              </Group>
            </Section>
            <Section title="Apps">
              <CardGrid>
                <AppCard
                  icon={icon(BubbleChatIcon)}
                  name="Agents"
                  description="Threads with a coding agent, shared."
                  foot={<span>1 working, 6 threads today</span>}
                  href="#agents"
                />
                <AppCard
                  icon={icon(LaptopIcon)}
                  name="Machines"
                  description="The computers threads run on."
                  foot={<span>2 of 3 online</span>}
                  href="#machines"
                />
                <AppCard icon="N" name="Notes" removed />
              </CardGrid>
              <CodeBlock
                language="ts"
                code={'export const theme = defineTheme({ name: "bb" });'}
              />
            </Section>
          </Column>
        </View>
      </SidebarLayout>
    </div>
  );
}

const mode = new URLSearchParams(location.search).get("mode");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UiProvider
      mode={mode === "dark" ? "dark" : mode === "light" ? "light" : "system"}
    >
      <Gallery />
    </UiProvider>
  </StrictMode>,
);
