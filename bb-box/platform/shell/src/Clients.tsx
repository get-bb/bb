/**
 * MCP clients, in Settings, for every member (oauth.ts; docs/protocol/2-calls.md, "Signing in
 * an MCP client"): the clients a person approved, each with the name it gave, where it sends the
 * person back to, when it was approved and when last used, and End, after a question that says
 * what stops working; and the one address to give a client. The owner's list has every member's,
 * and the owner ends any; a member sees and ends their own.
 *
 * Its own section, beside Tokens rather than in it: a token is made here and copied out, a client
 * is approved on the page it sends the person to, and what a person needs to tell clients apart
 * (where each sends back to) is not what tells tokens apart.
 *
 * The list is read when the section opens, after each change made here, and again whenever the
 * tab is shown (for "last used" and for a client approved in another tab).
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import {
  ConfirmDialog,
  CopyLine,
  EmptyRow,
  Group,
  ListRow,
  Row,
  Section,
  UnderRow,
} from "@bb-box/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ApprovedClient, CallFailed, type Me } from "./api.ts";
import { backTo } from "./Approve.tsx";
import { usePhone } from "./Rail.tsx";
import { day, lastUsed } from "./Tokens.tsx";

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : "Something went wrong.";

const nameOf = (client: ApprovedClient) =>
  client.client.name ?? "An unnamed client";

export function ClientsSection({
  me,
  onSignedOut,
}: {
  me: Me;
  onSignedOut: () => void;
}) {
  const [clients, setClients] = useState<ApprovedClient[] | undefined>(
    undefined,
  );
  const [mcp, setMcp] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  /** The client asked to be ended, while the question is open. */
  const [ending, setEnding] = useState<ApprovedClient | undefined>(undefined);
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
      const list = await api.clients();
      if (read !== reads.current) return;
      setClients(list.clients);
      setMcp(list.mcp);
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

  return (
    <Section
      title="MCP clients"
      description={
        isOwner
          ? "Programs that act as their person through this box's MCP server, once approved. You see everyone's."
          : "Programs that act as you through this box's MCP server, once you approve them."
      }
    >
      {error !== undefined && (
        <Banner status="error" role="alert" title={error} collapsible={false} />
      )}
      <Group title={isOwner ? "Everyone's clients" : "Your clients"} list>
        {clients !== undefined && clients.length === 0 && (
          <EmptyRow>No clients yet.</EmptyRow>
        )}
        {(clients ?? []).map((client) => (
          <ListRow
            key={client.id}
            data-client-row={client.id}
            name={nameOf(client)}
            lines={[
              isOwner
                ? client.member.id === me.me.id
                  ? "Yours"
                  : client.member.name
                : null,
              <span className="tokens-line">
                Sends back to {backTo(client.redirect)}
                {client.client.documentHost === undefined
                  ? ""
                  : `, described at ${client.client.documentHost}`}
              </span>,
              <span className="tokens-line">
                Approved {day(client.approvedAt)}, {lastUsed(client.lastUsedAt)}
              </span>,
            ]}
            {...(phone
              ? {
                  menu: [
                    {
                      label: "End",
                      variant: "destructive" as const,
                      onClick: () => setEnding(client),
                    },
                  ],
                }
              : {
                  end: (
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`End ${nameOf(client)}`}
                      onClick={() => setEnding(client)}
                    >
                      End
                    </Button>
                  ),
                })}
          />
        ))}
      </Group>
      <Group title="Connect">
        <Row
          title="Add a client"
          description="Give the client this address and nothing else. It sends you here to approve it."
        />
        {mcp !== undefined && (
          <UnderRow>
            <CopyLine label="MCP address" value={mcp} />
          </UnderRow>
        )}
      </Group>
      <ConfirmDialog
        open={ending !== undefined}
        title={`End ${ending === undefined ? "this client" : nameOf(ending)}?`}
        description={
          ending === undefined
            ? ""
            : `It stops working at once: its next request${ending.member.id === me.me.id ? "" : ` as ${ending.member.name}`} is refused. To use it again, connect it again and approve it.`
        }
        action="End client"
        onConfirm={async () => {
          try {
            await api.endClient(ending!.id);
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
