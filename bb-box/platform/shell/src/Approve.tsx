/**
 * The page an MCP client sends a person to (`/approve/<id>`, oauth.ts): who is asking, what
 * approving gives, Approve and Deny. The client's name is its own word for itself, and said to be
 * so; where it sends the person back to is the fact it cannot fake, and is shown as it is. A
 * person who is not signed in signs in first (`signIn`), and comes back to the same question.
 * Answered once: the browser is then sent back to the client.
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import {
  MetadataList,
  MetadataListItem,
} from "@astryxdesign/core/MetadataList";
import { Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Ask, CallFailed, type Me, type Redirect } from "./api.ts";
import { CardPage } from "./Card.tsx";

/** The question's id, when the page is one. */
export const approveInPath = () =>
  /^\/approve\/([A-Za-z0-9_-]{43})$/.exec(location.pathname)?.[1];

/** Where a client sends the person back to, in words. */
export const backTo = (redirect: Redirect) =>
  redirect.kind === "https"
    ? redirect.host
    : redirect.kind === "loopback"
      ? `${redirect.host}, a program on this computer`
      : `the app that opens ${redirect.host} links, on this computer`;

/** Schemes the page never sends the browser to, whatever the platform said. */
const neverTo = ["javascript:", "data:", "vbscript:", "blob:", "file:"];

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

type State =
  | { kind: "loading" }
  | { kind: "asking"; ask: Ask }
  | { kind: "sign-in" }
  | { kind: "refused"; title: string; message: string }
  | { kind: "answered"; approved: boolean; ask: Ask };

export function ApprovePage({
  id,
  me,
  signIn,
}: {
  id: string;
  /** Who is signed in; null when nobody is. */
  me: Me | null;
  /** The sign-in card, for a person who is not signed in. */
  signIn: ReactNode;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState<"approve" | "deny" | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setState({ kind: "asking", ask: await api.ask(id) });
    } catch (failure) {
      if (failure instanceof CallFailed && failure.status === 401)
        return setState({ kind: "sign-in" });
      setState({
        kind: "refused",
        title:
          failure instanceof CallFailed && failure.status === 404
            ? "This request has ended"
            : "This client cannot connect",
        message: messageOf(failure),
      });
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, me]);

  if (state.kind === "loading") return null;
  if (state.kind === "sign-in") return signIn;
  if (state.kind === "refused") {
    return (
      <CardPage>
        <Heading level={1} justify="center">
          {state.title}
        </Heading>
        <div className="notice">
          <Banner
            status="error"
            role="alert"
            title={state.message}
            collapsible={false}
          />
        </div>
      </CardPage>
    );
  }

  const { ask } = state;
  const name = ask.client.name ?? "An MCP client";

  if (state.kind === "answered") {
    return (
      <CardPage>
        <Heading level={1} justify="center">
          {state.approved ? `${name} is connected` : "Not connected"}
        </Heading>
        <Text
          as="p"
          type="body"
          color="secondary"
          display="block"
          justify="center"
          className="lead"
          role="status"
        >
          {state.approved
            ? `You are being sent back to ${backTo(ask.redirect)}. You can close this tab.`
            : `${name} was told you said no. You can close this tab.`}
        </Text>
      </CardPage>
    );
  }

  const respond = async (approve: boolean) => {
    setError(undefined);
    setBusy(approve ? "approve" : "deny");
    try {
      const { url } = await api.answerAsk(id, approve);
      if (neverTo.includes(new URL(url).protocol))
        throw new Error("The client's address cannot be opened.");
      setState({ kind: "answered", approved: approve, ask });
      location.assign(url);
    } catch (failure) {
      if (failure instanceof CallFailed && failure.status === 401)
        return setState({ kind: "sign-in" });
      setError(messageOf(failure));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <CardPage width={440}>
      <Heading level={1} justify="center">
        Connect {name}?
      </Heading>
      <Text
        as="p"
        type="body"
        color="secondary"
        display="block"
        justify="center"
        className="lead"
      >
        An MCP client asks to act as you in {me?.workspace.name ?? "this box"}.
      </Text>
      <div className="approve-facts" data-approve="">
        <MetadataList label={{ position: "top" }}>
          <MetadataListItem label="It calls itself">
            <Text type="body">
              {ask.client.name ?? "Nothing"}{" "}
              <Text type="body" color="secondary">
                (its own word, not checked)
              </Text>
            </Text>
          </MetadataListItem>
          {ask.client.documentHost !== undefined && (
            <MetadataListItem label="Described at">
              <Text type="body">{ask.client.documentHost}</Text>
            </MetadataListItem>
          )}
          <MetadataListItem label="Sends you back to">
            <Text type="body" weight="medium" data-redirect-host="">
              {backTo(ask.redirect)}
            </Text>
          </MetadataListItem>
          <MetadataListItem label="If you approve">
            <Text type="body">
              It can do what you can do here, through this box's APIs, until you
              end it in Settings.
            </Text>
          </MetadataListItem>
        </MetadataList>
      </div>
      {ask.redirect.kind !== "https" && (
        <div className="notice">
          <Banner
            status="warning"
            title={
              ask.redirect.kind === "loopback"
                ? "Any program on this computer can listen there. Approve only if you are connecting this client yourself, now."
                : `Any app can claim ${ask.redirect.host} links. Approve only if you are connecting this client yourself, now.`
            }
            collapsible={false}
          />
        </div>
      )}
      {error !== undefined && (
        <div className="notice">
          <Banner
            status="error"
            role="alert"
            title={error}
            collapsible={false}
          />
        </div>
      )}
      <div className="approve-actions">
        <Button
          label="Deny"
          variant="secondary"
          width="100%"
          isLoading={busy === "deny"}
          isDisabled={busy === "approve"}
          onClick={() => void respond(false)}
        />
        <Button
          label="Approve"
          variant="primary"
          width="100%"
          isLoading={busy === "approve"}
          isDisabled={busy === "deny"}
          onClick={() => void respond(true)}
        />
      </div>
      {me !== null && (
        <Text
          as="p"
          type="supporting"
          color="secondary"
          display="block"
          justify="center"
          className="approve-who"
        >
          Signed in as {me.me.name} ({me.me.email})
        </Text>
      )}
    </CardPage>
  );
}
