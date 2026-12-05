/**
 * Tokens, in Settings, for every member (docs/protocol/2-calls.md, "A person's own token"): a
 * token of one's own acts as oneself from outside the box (git on a laptop, an MCP client, a
 * script). The list of those that hold, made when, last used, ending when; New token, with its
 * name and how long it lasts; the token shown once, with the three ways to use it on this box's
 * own address; and End, after a question that says what stops working. The owner's list has
 * every member's, and the owner ends any; a member sees and ends their own.
 *
 * The list is read when the section opens, after each change made here, and again whenever the
 * tab is shown (for "last used"). It holds no wait open.
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  ConfirmDialog,
  CopyLine,
  EmptyRow,
  Group,
  ListRow,
  Refusal,
  Row,
  Section,
  TaskDialog,
} from "@bb-box/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, CallFailed, type Me, type PersonalToken } from "./api.ts";
import { usePhone } from "./Rail.tsx";

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

/** A date, kept on one line where a row's line wraps. */
export const day = (at: number) =>
  new Date(at)
    .toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    })
    .replaceAll(" ", "\u00a0");

/** When a token was last used, coarsely: the platform keeps it to within an hour. */
export const lastUsed = (at: number | null) => {
  if (at === null) return "never used";
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return "last used today";
  if (at >= start.getTime() - 24 * 60 * 60 * 1000) return "last used yesterday";
  return `last used ${day(at)}`;
};

/** How long a token lasts: the platform takes these and no other. */
const lives = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
];

export function TokensSection({
  me,
  onSignedOut,
}: {
  me: Me;
  onSignedOut: () => void;
}) {
  const [tokens, setTokens] = useState<PersonalToken[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  /** Whether New token is open. */
  const [making, setMaking] = useState(false);
  /** The token asked to be ended, while the question is open. */
  const [ending, setEnding] = useState<PersonalToken | undefined>(undefined);
  const phone = usePhone();
  const isOwner = me.me.role === "owner";

  const signedOutOn = useCallback(
    (failure: unknown) => {
      if (failure instanceof CallFailed && failure.status === 401)
        onSignedOut();
    },
    [onSignedOut],
  );

  /** How many reads were asked: only the last one's answer is drawn. */
  const reads = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++reads.current;
    try {
      const list = await api.tokens();
      if (read !== reads.current) return;
      setTokens(list.tokens);
      setError(undefined);
    } catch (failure) {
      signedOutOn(failure);
      if (read === reads.current) setError(messageOf(failure));
    }
  }, [signedOutOn]);

  useEffect(() => {
    void refresh();
    const shown = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [refresh]);

  const whose = (token: PersonalToken) =>
    token.member.id === me.me.id ? "Yours" : token.member.name;

  return (
    <Section
      title="Tokens"
      description={
        isOwner
          ? "A token acts as its person from outside this box: git, a script, an MCP client that cannot sign in. You see everyone's."
          : "A token acts as you from outside this box: git, a script, an MCP client that cannot sign in."
      }
    >
      {error !== undefined && (
        <Banner status="error" role="alert" title={error} collapsible={false} />
      )}
      <Group title={isOwner ? "Everyone's tokens" : "Your tokens"} list>
        {tokens !== undefined && tokens.length === 0 && (
          <EmptyRow>No tokens yet.</EmptyRow>
        )}
        {(tokens ?? []).map((token) => (
          <ListRow
            key={token.id}
            data-token-row={token.id}
            name={token.name}
            lines={[
              isOwner ? whose(token) : null,
              <span className="tokens-line">
                Made {day(token.madeAt)}, {lastUsed(token.lastUsedAt)}, ends{" "}
                {day(token.expiresAt)}
              </span>,
            ]}
            {...(phone
              ? {
                  menu: [
                    {
                      label: "End",
                      variant: "destructive" as const,
                      onClick: () => setEnding(token),
                    },
                  ],
                }
              : {
                  end: (
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`End ${token.name}`}
                      onClick={() => setEnding(token)}
                    >
                      End
                    </Button>
                  ),
                })}
          />
        ))}
      </Group>
      <Group title="New">
        <Row
          title="Make a token"
          description="It acts as you, with what you may do here, wherever it is used."
          end={
            <Button
              size="sm"
              label="New token"
              onClick={() => setMaking(true)}
            />
          }
        />
      </Group>
      {making && (
        <NewToken
          me={me}
          onMade={refresh}
          onFailure={signedOutOn}
          onClose={() => setMaking(false)}
        />
      )}
      <ConfirmDialog
        open={ending !== undefined}
        title={`End ${ending?.name ?? "this token"}?`}
        description={
          ending === undefined
            ? ""
            : `${ending.member.id === me.me.id ? "Whatever uses it" : `Whatever uses ${ending.member.name}'s token`} stops working at once: git, an MCP client or a script that sends it is refused. It cannot be used again.`
        }
        action="End token"
        onConfirm={async () => {
          try {
            await api.endToken(ending!.id);
          } catch (failure) {
            signedOutOn(failure);
            throw failure;
          } finally {
            await refresh();
          }
        }}
        onClose={() => setEnding(undefined)}
      />
    </Section>
  );
}

/**
 * New token: its name and how long it lasts; once made, the token, shown this once, and the
 * three ways to use it on this box's own address.
 */
function NewToken({
  me,
  onMade,
  onFailure,
  onClose,
}: {
  me: Me;
  onMade: () => Promise<unknown>;
  onFailure: (failure: unknown) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState("90");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [made, setMade] = useState<string | undefined>(undefined);

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(undefined);
    try {
      const answer = await api.makeToken(name, Number(days));
      setMade(answer.token);
    } catch (failure) {
      onFailure(failure);
      setRefusal(messageOf(failure));
    } finally {
      setBusy(false);
      await onMade();
    }
  };

  if (made !== undefined) {
    const box = location.origin;
    const header = `Authorization: Bearer ${made}`;
    return (
      <TaskDialog
        title={`Your token: ${name}`}
        width={600}
        data-new-token=""
        onClose={onClose}
        footer={<Button label="Done" variant="primary" onClick={onClose} />}
      >
        <div className="tokens-shown">
          <CopyLine label="Token" value={made} />
          <Text as="p" type="body" role="status">
            Copy it now: it will not be shown again.
          </Text>
        </div>
        <div className="tokens-ways">
          <Way title="List what it reaches">
            <CopyLine
              label="List the APIs"
              value={`curl -sS -H "${header}" "${box}/api/w/${me.workspace.id}/apis"`}
            />
          </Way>
          <Way title="Push the app my-app with git, or give git the token as the password, with any user name">
            <CopyLine
              label="Push with git"
              value={`git -c http.extraHeader="${header}" push "${box}/git/my-app.git" HEAD:main`}
            />
          </Way>
          <Way title="An MCP client that cannot sign in by itself: the address, and the header to send">
            <CopyLine label="MCP address" value={`${box}/mcp`} />
            <CopyLine label="MCP header" value={header} />
          </Way>
        </div>
      </TaskDialog>
    );
  }

  return (
    <TaskDialog
      title="New token"
      subtitle="It acts as you, with what you may do here, from wherever it is used."
      data-new-token=""
      onClose={onClose}
      onSubmit={() => void make()}
      footer={
        <>
          <Button
            label="Cancel"
            variant="ghost"
            isDisabled={busy}
            onClick={onClose}
          />
          <Button
            label="Make token"
            type="submit"
            variant="primary"
            isLoading={busy}
          />
        </>
      }
    >
      <TextInput
        label="Name"
        description="What it is for, such as the laptop it is on."
        value={name}
        onChange={setName}
        {...({ required: true, maxLength: 100, autoFocus: true } as object)}
      />
      <Selector label="Lasts" options={lives} value={days} onChange={setDays} />
      <Refusal>{refusal}</Refusal>
    </TaskDialog>
  );
}

/** One way to use a token: what it is, then the lines to copy. */
function Way({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="tokens-way">
      <Text as="p" type="supporting" color="secondary">
        {title}
      </Text>
      {children}
    </div>
  );
}
