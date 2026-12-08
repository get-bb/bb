/**
 * Apps, in Settings, for the owner (docs/installing-apps.md, step 2, piece 10): the apps this
 * workspace runs and their live versions; each app's versions, to go back or forward; an upload;
 * removing an app with the apps that depend on it; installing again one that came with bb box,
 * or the tip of main of one that was pushed (its repository is kept); and deleting the data, and
 * the repository, a removed app left. What an agent of the owner's did is seen and undone
 * here.
 *
 * The list is read again whenever the shell's list of apps changes (the rail's wait on
 * `/shell/apps`), so a change made elsewhere shows without a reload, and after each change made
 * here. Sentences from the platform are shown as they are.
 */
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { TextInput } from "@astryxdesign/core/TextInput";
import { UploadIcon } from "./icons.tsx";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { List } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import {
  AppCard,
  CardGrid,
  ConfirmDialog,
  EmptyRow,
  Group,
  ListRow,
  Mark,
  Refusal,
  Section,
  TaskDialog,
  UnderRow,
} from "@bb-box/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  api,
  CallFailed,
  type AppInfo,
  type Done,
  type InstalledApp,
  type Me,
  type VersionInfo,
} from "./api.ts";

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

/**
 * A refusal's sentence, and what the process printed when the platform gave that too (after
 * "It printed:", on lines of its own).
 */
const splitOutput = (text: string) => {
  const at = text.indexOf(" It printed:\n");
  return at === -1
    ? { sentence: text, output: undefined }
    : {
        sentence: `${text.slice(0, at)} It printed:`,
        output: text.slice(at + " It printed:\n".length),
      };
};

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
const moment = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Names in a sentence: "Board", "Board and Wall", "Board, Wall and Pins". */
const together = (names: ReadonlyArray<string>) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** How many of its last lines a build under way shows on the page. */
const shownLines = 8;

/** What is under way on an app, said in its row while its buttons wait. */
type Doing = "Going live" | "Removing" | "Installing" | "Deleting data";

/** One thing that can be done to an app from its row. */
interface Action {
  /** What the button says. */
  readonly words: string;
  /** Its name for a reader of the page, with the app's ("Remove Notes"). */
  readonly label: string;
  readonly destructive?: boolean;
  /** False for one that changes nothing, and so need not wait while a change is under way. */
  readonly waits?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
}

/** A line of a row that wraps, rather than being cut short, on a narrow screen. */
const Line = ({ children }: { children: ReactNode }) => (
  <span className="apps-line">{children}</span>
);

/** What a change answered, said under its row or in its dialog. */
interface Said {
  readonly id: string;
  /** The version it was about, in the list of versions. */
  readonly version?: number;
  readonly text: string;
  readonly refused: boolean;
}

export function AppsSection({
  me,
  rail,
  appsVersion,
  onSignedOut,
}: {
  me: Me;
  /** The shell's list of apps, for their icons. */
  rail: ReadonlyArray<AppInfo>;
  /** The shell's list of apps' version: another one means an app was installed, replaced or removed. */
  appsVersion: string | undefined;
  onSignedOut: () => void;
}) {
  const [apps, setApps] = useState<InstalledApp[] | undefined>(undefined);
  /** Members' names by id, for who installed what. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState<string | undefined>(undefined);
  const [doing, setDoing] = useState<ReadonlyMap<string, Doing>>(new Map());
  const [said, setSaid] = useState<Said | undefined>(undefined);
  /** The app whose versions are open. */
  const [versionsOf, setVersionsOf] = useState<string | undefined>(undefined);
  /** The app being removed, and the apps the question names to go with it. */
  const [removing, setRemoving] = useState<
    { app: InstalledApp; along: string[] } | undefined
  >(undefined);
  const [deleting, setDeleting] = useState<InstalledApp | undefined>(undefined);

  const [query, setQuery] = useState("");
  const matches = (app: InstalledApp) =>
    app.name.toLowerCase().includes(query.trim().toLowerCase());

  const signedOutOn = useCallback(
    (failure: unknown) => {
      if (failure instanceof CallFailed && failure.status === 401)
        onSignedOut();
    },
    [onSignedOut],
  );

  /** How many reads were asked: only the last one's answer is drawn, whichever comes first. */
  const reads = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++reads.current;
    try {
      const [list, people] = await Promise.all([
        api.installed(),
        api.members(),
      ]);
      if (read !== reads.current) return list.apps;
      setApps(list.apps);
      setNames(
        new Map(people.members.map((person) => [person.id, person.name])),
      );
      setError(undefined);
      return list.apps;
    } catch (failure) {
      signedOutOn(failure);
      if (read === reads.current) setError(messageOf(failure));
      return undefined;
    }
  }, [signedOutOn]);

  // Read again whenever the rail's list changes: an agent may install an app while this is open.
  useEffect(() => {
    void refresh();
  }, [refresh, appsVersion]);

  /** Runs a change of one app: its row says so, its buttons wait, and the list is read after. */
  const change = async (
    id: string,
    what: Doing,
    action: () => Promise<Done>,
    version?: number,
  ) => {
    setDoing((before) => new Map(before).set(id, what));
    setSaid(undefined);
    try {
      await action();
    } catch (failure) {
      signedOutOn(failure);
      setSaid({
        id,
        ...(version === undefined ? {} : { version }),
        text: messageOf(failure),
        refused: true,
      });
    } finally {
      setDoing((before) => {
        const after = new Map(before);
        after.delete(id);
        return after;
      });
      await refresh();
    }
  };

  const nameOf = (id: string) => apps?.find((app) => app.id === id)?.name ?? id;
  const who = (version: VersionInfo) =>
    version.installedBy === null
      ? "someone"
      : version.installedBy === me.me.id
        ? "you"
        : (names.get(version.installedBy) ?? "someone no longer here");
  const cameFrom = (version: VersionInfo | undefined, when: typeof day) =>
    version === undefined
      ? null
      : version.source === "bb-box"
        ? "came with bb box"
        : version.source === "git"
          ? `pushed by ${who(version)} on ${when(version.installedAt)}, commit ${version.commit?.slice(0, 7) ?? ""}`
          : `installed by ${who(version)} on ${when(version.installedAt)}`;

  /**
   * A row's actions: buttons beside it on a wide screen, quiet for those that take something
   * away; on a phone, its menu, so that its lines keep the row's width. Each that changes the
   * app waits while a change of it is under way.
   */
  const actions = (
    app: InstalledApp,
    busy: Doing | undefined,
    given: ReadonlyArray<Action | false>,
  ) => {
    const list = given.filter((action) => action !== false);
    return {
      end: (
        <>
          {list.map((action) => (
            <Button
              key={action.words}
              size="sm"
              variant={action.destructive === true ? "ghost" : "secondary"}
              label={action.label}
              isDisabled={busy !== undefined && action.waits !== false}
              isLoading={action.loading === true}
              onClick={action.onClick}
            >
              {action.words}
            </Button>
          ))}
        </>
      ),
    };
  };

  const installed = (apps ?? []).filter((app) => app.live !== null);
  const removed = (apps ?? []).filter((app) => app.live === null);
  const open = apps?.find((app) => app.id === versionsOf);

  return (
    <Section
      title="Apps"
      description="What this workspace runs. Only you can see and change this."
    >
      {error !== undefined && (
        <Banner status="error" role="alert" title={error} collapsible={false} />
      )}
      <Upload
        query={query}
        setQuery={setQuery}
        onDone={refresh}
        onFailure={signedOutOn}
      />
      {apps !== undefined && installed.length === 0 && (
        <Group title="Installed">
          <EmptyRow>No apps are installed.</EmptyRow>
        </Group>
      )}
      {installed.length > 0 && (
        <div role="region" aria-label="Installed">
          <CardGrid>
            {installed.filter(matches).map((app) => {
              const live = app.versions.find(
                (version) => version.n === app.live,
              );
              const busy = doing.get(app.id);
              const refusal = said?.id === app.id && said.version === undefined;
              return (
                <AppCard
                  key={app.id}
                  data-app-row={app.id}
                  name={app.name}
                  icon={<AppIcon app={app} rail={rail} />}
                  headEnd={
                    <MoreMenu
                      size="sm"
                      label={`More actions for ${app.name}`}
                      items={[
                        {
                          label: "Versions",
                          onClick: () => {
                            setSaid(undefined);
                            setVersionsOf(app.id);
                          },
                        },
                        ...(busy
                          ? []
                          : [
                              {
                                label: "Remove",
                                variant: "destructive" as const,
                                onClick: () => {
                                  setSaid(undefined);
                                  setRemoving({ app, along: app.dependents });
                                },
                              },
                            ]),
                      ]}
                    />
                  }
                  description={
                    rail.find((entry) => entry.id === app.id)?.description ??
                    "Installed in this workspace."
                  }
                  foot={
                    <>
                      <Line>
                        Version {app.live}, {cameFrom(live, day) ?? "installed"}
                      </Line>
                      {app.usesEveryApi && <Mark>Uses every API</Mark>}
                      {busy && <Mark>{busy}</Mark>}
                      {app.problem && <Refusal inline>{app.problem}</Refusal>}
                      {refusal && <Refusal inline>{said.text}</Refusal>}
                    </>
                  }
                />
              );
            })}
          </CardGrid>
        </div>
      )}

      {removed.length > 0 && (
        <Section
          title="Removed"
          description="Its data is kept until you delete it. Install it again to pick up where it was."
        >
          <CardGrid>
            {removed.filter(matches).map((app) => {
              const busy = doing.get(app.id);
              const refusal = said?.id === app.id;
              return (
                <AppCard
                  removed
                  key={app.id}
                  data-app-row={app.id}
                  name={app.name}
                  icon={<AppIcon app={app} rail={rail} />}
                  description={
                    <>
                      {app.comesWithBbBox && "Came with bb box. "}
                      {app.dataKept && "Its data is kept."}
                      {app.repository && " Its repository is kept."}
                    </>
                  }
                  foot={
                    <>
                      {busy && <Mark>{busy}</Mark>}
                      {refusal && <Refusal inline>{said.text}</Refusal>}
                      {
                        actions(app, busy, [
                          (app.comesWithBbBox || app.repository === true) && {
                            words: "Install",
                            label: `Install ${app.name} again`,
                            loading: busy === "Installing",
                            onClick: () =>
                              void change(app.id, "Installing", () =>
                                api.installAgain(app.id),
                              ),
                          },
                          (app.dataKept === true ||
                            app.repository === true) && {
                            words: "Delete data",
                            label: `Delete the data of ${app.name}`,
                            destructive: true,
                            onClick: () => {
                              setSaid(undefined);
                              setDeleting(app);
                            },
                          },
                        ]).end
                      }
                    </>
                  }
                />
              );
            })}
          </CardGrid>
        </Section>
      )}

      {open !== undefined && (
        <Versions
          app={open}
          busy={doing.get(open.id)}
          said={said?.id === open.id ? said : undefined}
          cameFrom={(version) => cameFrom(version, moment)}
          makeLive={(n) =>
            void change(
              open.id,
              "Going live",
              () => api.makeLive(open.id, n),
              n,
            )
          }
          onClose={() => setVersionsOf(undefined)}
        />
      )}

      <ConfirmDialog
        open={removing !== undefined}
        title={`Remove ${removing?.app.name ?? "this app"}?`}
        description={
          removing === undefined
            ? ""
            : removing.along.length === 0
              ? "It stops and leaves the rail. Its data is kept: installing it again finds it."
              : `${together(removing.along.map(nameOf))} ${removing.along.length === 1 ? "depends" : "depend"} on it and ${removing.along.length === 1 ? "is" : "are"} removed with it. They all stop and leave the rail. Their data is kept: installing an app again finds its data.`
        }
        action={
          removing === undefined || removing.along.length === 0
            ? "Remove"
            : `Remove ${removing.along.length + 1} apps`
        }
        onConfirm={async () => {
          const { app, along } = removing!;
          setDoing((before) => new Map(before).set(app.id, "Removing"));
          try {
            await api.removeApp(app.id, along);
          } catch (failure) {
            signedOutOn(failure);
            const now =
              failure instanceof CallFailed &&
              failure.status === 409 &&
              Array.isArray(failure.refusal["removes"])
                ? (failure.refusal["removes"] as string[])
                : undefined;
            if (now === undefined) throw failure;
            // The apps that depend on it changed since the question was asked: it is asked
            // again, with the list as it is now.
            await refresh();
            setRemoving({ app, along: now });
            throw new Error(
              "The apps removed with it changed meanwhile. Here they are as they are now.",
              { cause: failure },
            );
          } finally {
            setDoing((before) => {
              const after = new Map(before);
              after.delete(app.id);
              return after;
            });
            await refresh();
          }
        }}
        onClose={() => setRemoving(undefined)}
      />

      <ConfirmDialog
        open={deleting !== undefined}
        title={`Delete the data of ${deleting?.name ?? "this app"}?`}
        description={
          deleting?.repository === true
            ? "Everything it kept in this workspace is deleted, and its repository with every commit pushed to it, and cannot be brought back. Installing it again starts it with none."
            : "Everything it kept in this workspace is deleted, and cannot be brought back. Installing it again starts it with none."
        }
        action="Delete data"
        onConfirm={async () => {
          const app = deleting!;
          setDoing((before) => new Map(before).set(app.id, "Deleting data"));
          try {
            await api.deleteData(app.id);
          } catch (failure) {
            signedOutOn(failure);
            throw failure;
          } finally {
            setDoing((before) => {
              const after = new Map(before);
              after.delete(app.id);
              return after;
            });
            await refresh();
          }
        }}
        onClose={() => setDeleting(undefined)}
      />
    </Section>
  );
}

/** An app's icon: the rail's, while it has one there; or the first letter of its name. */
function AppIcon({
  app,
  rail,
}: {
  app: InstalledApp;
  rail: ReadonlyArray<AppInfo>;
}) {
  const icon = rail.find((shown) => shown.id === app.id)?.icon;
  const letter = [...app.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  return (
    <span className="apps-icon" aria-hidden>
      {icon !== undefined && app.live !== null ? (
        <img src={icon} alt="" draggable={false} />
      ) : (
        letter
      )}
    </span>
  );
}

/** Scrolls what was printed to its end, as it is drawn: the last lines say what went wrong. */
const atEnd = (pre: HTMLPreElement | null) => {
  if (pre !== null) pre.scrollTop = pre.scrollHeight;
};

/** What a process printed, behind a disclosure (open from the start when `open`). */
function Printed({
  output,
  words = "What it printed",
  open = false,
}: {
  output: string;
  words?: string;
  open?: boolean;
}) {
  return (
    <span className="apps-printed">
      <Collapsible
        trigger={
          <Text type="supporting" color="secondary">
            {words}
          </Text>
        }
        defaultIsOpen={open}
      >
        <pre ref={atEnd}>{output}</pre>
      </Collapsible>
    </span>
  );
}

/**
 * A refusal from the platform: its sentence, and what was printed behind a disclosure, open
 * from the start when `open` (an upload's own refusal: what failed is what is wanted).
 */
function RefusalWithOutput({
  text,
  open = false,
}: {
  text: string;
  open?: boolean;
}) {
  const { sentence, output } = splitOutput(text);
  return (
    <span className="apps-refused">
      <Refusal inline>{sentence}</Refusal>
      {output !== undefined && <Printed output={output} open={open} />}
    </span>
  );
}

/** One app's versions, newest first, each that is ready with Make live. */
function Versions({
  app,
  busy,
  said,
  cameFrom,
  makeLive,
  onClose,
}: {
  app: InstalledApp;
  busy: Doing | undefined;
  said: Said | undefined;
  cameFrom: (version: VersionInfo) => string | null;
  makeLive: (n: number) => void;
  onClose: () => void;
}) {
  /** The version being made live here. */
  const asked = useRef<number | undefined>(undefined);
  if (busy === undefined) asked.current = undefined;
  const capital = (words: string | null) =>
    words === null ? null : words[0]!.toUpperCase() + words.slice(1);
  return (
    <TaskDialog
      title={`Versions of ${app.name}`}
      subtitle="Newest first. Make one live to go back or forward."
      width={560}
      data-app-versions={app.id}
      onClose={onClose}
      footer={<Button label="Close" variant="secondary" onClick={onClose} />}
    >
      <List hasDividers aria-label={`Versions of ${app.name}`}>
        {app.versions.map((version) => {
          const live = version.n === app.live;
          const going = busy === "Going live" && asked.current === version.n;
          return (
            <ListRow
              key={version.n}
              data-version-row={String(version.n)}
              name={`Version ${version.n}`}
              marks={
                <>
                  {live && <Mark tone="success">Live</Mark>}
                  {going && <Mark>Going live</Mark>}
                  {version.state === "building" && <Mark>Building</Mark>}
                  {version.state === "refused" && (
                    <Mark tone="error">Refused</Mark>
                  )}
                  {version.state === "gone" && <Mark>Files deleted</Mark>}
                </>
              }
              lines={[
                <Line>{capital(cameFrom(version))}</Line>,
                version.state === "refused" && version.output !== undefined ? (
                  <RefusalWithOutput text={version.output} />
                ) : null,
                version.build !== undefined ? (
                  <Printed
                    output={version.build}
                    words="What its build printed"
                  />
                ) : null,
                said?.version === version.n ? (
                  said.refused ? (
                    <RefusalWithOutput text={said.text} />
                  ) : (
                    said.text
                  )
                ) : null,
              ]}
              end={
                version.state === "ready" && !live ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    label={`Make version ${version.n} live`}
                    isDisabled={busy !== undefined}
                    isLoading={going}
                    onClick={() => {
                      asked.current = version.n;
                      makeLive(version.n);
                    }}
                  >
                    Make live
                  </Button>
                ) : undefined
              }
            />
          );
        })}
      </List>
    </TaskDialog>
  );
}

/**
 * Upload: a `.tgz` chosen here is sent as it is read from the disk (never into memory first),
 * and the platform's answer is said under the row: the version now live, "already live", or
 * the sentence that refused it with what was printed.
 */
function Upload({
  query,
  setQuery,
  onDone,
  onFailure,
}: {
  query: string;
  setQuery: (q: string) => void;
  onDone: () => Promise<unknown>;
  onFailure: (failure: unknown) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<string | undefined>(undefined);
  /** While it is built: what the platform said it builds, and the last lines the build printed. */
  const [building, setBuilding] = useState<
    { title: string; lines: ReadonlyArray<string> } | undefined
  >(undefined);
  const [answer, setAnswer] = useState<
    { text: string; refused: boolean; built?: boolean } | undefined
  >(undefined);

  const send = async (file: File) => {
    setSending(file.name);
    setBuilding(undefined);
    setAnswer(undefined);
    try {
      const done = await api.install(file, (line) =>
        setBuilding((before) =>
          before === undefined || /^Building .* version \d+\.$/.test(line)
            ? { title: line, lines: [] }
            : { ...before, lines: [...before.lines, line].slice(-shownLines) },
        ),
      );
      setAnswer({ text: done.message, refused: false });
    } catch (failure) {
      onFailure(failure);
      setAnswer({
        text: messageOf(failure),
        refused: true,
        // A build that failed shows the end of what it printed at once: that is the answer.
        built:
          failure instanceof CallFailed &&
          failure.refusal["name"] === "BuildFailed",
      });
    } finally {
      setSending(undefined);
      setBuilding(undefined);
      await onDone();
    }
  };

  return (
    <div className="app-upload">
      <div className="app-toolbar">
        <TextInput
          label="Search apps"
          isLabelHidden
          placeholder="Search apps..."
          size="sm"
          value={query}
          onChange={setQuery}
        />
        <input
          ref={input}
          type="file"
          accept=".tgz,.gz,application/gzip"
          aria-label="App archive"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file !== undefined) void send(file);
          }}
        />
        <Button
          size="sm"
          label="Upload an app"
          icon={<UploadIcon />}
          variant="primary"
          isLoading={sending !== undefined}
          onClick={() => input.current?.click()}
        />
      </div>
      {sending !== undefined && building === undefined && (
        <UnderRow>
          <Text as="p" type="body" color="secondary">
            Installing {sending}. An app with a backend can take up to 30
            seconds to start.
          </Text>
        </UnderRow>
      )}
      {sending !== undefined && building !== undefined && (
        <UnderRow>
          <span className="apps-building" data-upload-building="">
            <Text as="p" type="body" color="secondary" role="status">
              {building.title.replace(/\.$/, "")} from {sending}. It goes live
              once it is built and starts.
            </Text>
            {building.lines.length > 0 && (
              <pre>{building.lines.join("\n")}</pre>
            )}
          </span>
        </UnderRow>
      )}
      {answer !== undefined && (
        <UnderRow>
          {answer.refused ? (
            <RefusalWithOutput text={answer.text} open={answer.built} />
          ) : (
            <Text as="p" type="body" role="status">
              {answer.text}
            </Text>
          )}
        </UnderRow>
      )}
    </div>
  );
}
