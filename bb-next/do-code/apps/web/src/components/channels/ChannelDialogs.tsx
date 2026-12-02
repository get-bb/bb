/**
 * do-code: the Channels side's small dialogs: making a channel (its name, what it is for,
 * whether only its members see it), choosing a teammate, for a direct message or to add to a
 * private channel, and a place's notes (what the agent remembers there, `plugins/memory`).
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Switch } from "@astryxdesign/core/Switch";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useState } from "react";

import { api } from "../docode/api";

import { channelNameOf } from "./channels.logic";
import { PersonFace } from "./ChannelMessage";

const reasonOf = (error: unknown) =>
  error instanceof Error && error.message !== "" ? error.message : "Do Code could not do that.";

export function NewChannelDialog(props: {
  close: () => void;
  create: (input: { name: string; description: string; private: boolean }) => Promise<unknown>;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const made = channelNameOf(name);
  const closeIf = (open: boolean) => {
    if (!open) props.close();
  };
  return (
    <Dialog isOpen onOpenChange={closeIf} purpose="form" width={420}>
      <form
        className="flex min-h-0 flex-col"
        data-channels-new-channel=""
        onSubmit={(event) => {
          event.preventDefault();
          if (made === "" || busy) return;
          setBusy(true);
          props
            .create({ name: made, description: description.trim(), private: hidden })
            .then(props.close, (failed: unknown) => {
              setBusy(false);
              setError(reasonOf(failed));
            });
        }}
      >
        <Layout
          header={<DialogHeader title="New channel" onOpenChange={closeIf} />}
          content={
            <LayoutContent>
              <div className="flex flex-col gap-4">
                <TextInput
                  label="Name"
                  value={name}
                  placeholder="storefront"
                  hasAutoFocus
                  onChange={(value) => {
                    setName(value);
                    setError(null);
                  }}
                  {...(name !== "" && made !== name.trim()
                    ? { description: `It will be #${made}` }
                    : {})}
                />
                <TextInput
                  label="What it is for"
                  value={description}
                  placeholder="Checkout, cart and the product pages"
                  onChange={setDescription}
                />
                <Switch
                  label="Private"
                  description="Only the people in it see it."
                  value={hidden}
                  onChange={setHidden}
                />
                {error === null ? null : <Banner status="error" title={error} role="alert" />}
              </div>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <div className="flex justify-end gap-2">
                <Button label="Cancel" variant="secondary" onClick={props.close} />
                <Button
                  label="Create"
                  variant="primary"
                  type="submit"
                  isDisabled={made === "" || busy}
                />
              </div>
            </LayoutFooter>
          }
        />
      </form>
    </Dialog>
  );
}

export function PickPersonDialog(props: {
  title: string;
  people: readonly { id: string; name: string; email?: string | null }[];
  empty: string;
  close: () => void;
  pick: (userId: string) => Promise<unknown>;
}) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const wanted = query.trim().toLowerCase();
  const shown = props.people.filter(
    (person) =>
      wanted === "" ||
      person.name.toLowerCase().includes(wanted) ||
      (person.email ?? "").toLowerCase().includes(wanted),
  );
  const closeIf = (open: boolean) => {
    if (!open) props.close();
  };
  return (
    <Dialog isOpen onOpenChange={closeIf} width={400}>
      <Layout
        header={<DialogHeader title={props.title} onOpenChange={closeIf} />}
        content={
          <LayoutContent>
            <div className="flex flex-col gap-3" data-channels-pick-person="">
              {props.people.length > 6 ? (
                <TextInput
                  label="Find someone"
                  isLabelHidden
                  placeholder="Find someone"
                  value={query}
                  hasAutoFocus
                  onChange={setQuery}
                />
              ) : null}
              {shown.length === 0 ? (
                <p className="py-2 text-sm text-muted-foreground">{props.empty}</p>
              ) : (
                <div className="ch-pick">
                  {shown.map((person) => (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() =>
                        void props
                          .pick(person.id)
                          .then(props.close, (failed: unknown) => setError(reasonOf(failed)))
                      }
                    >
                      <PersonFace userId={person.id} name={person.name} size={26} />
                      <span className="min-w-0 flex-1 truncate">{person.name}</span>
                      {person.email ? <span className="ch-email">{person.email}</span> : null}
                    </button>
                  ))}
                </div>
              )}
              {error === null ? null : <Banner status="error" title={error} role="alert" />}
            </div>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}

/** `PlaceNotes` in `plugins/memory/contract.ts`. */
interface PlaceNotes {
  readonly notes: string;
  readonly limit: number;
}

/**
 * A place's notes: what the agent of every session there is told, and writes as it learns.
 * Anyone in the place reads and corrects them here.
 */
export function PlaceNotesDialog(props: {
  workspaceId: string;
  channelId: string;
  close: () => void;
}) {
  const { workspaceId, channelId } = props;
  const [notes, setNotes] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const signal = new AbortController();
    api
      .get<PlaceNotes>(`/memory/channels/${encodeURIComponent(channelId)}`, {
        query: { workspaceId },
        signal: signal.signal,
      })
      .then(
        (found) => setNotes(found.notes),
        (failed: unknown) => {
          if (!signal.signal.aborted) setError(reasonOf(failed));
        },
      );
    return () => signal.abort();
  }, [workspaceId, channelId]);
  const closeIf = (open: boolean) => {
    if (!open) props.close();
  };
  return (
    <Dialog isOpen onOpenChange={closeIf} purpose="form" width={480}>
      <form
        className="flex min-h-0 flex-col"
        data-channels-notes=""
        onSubmit={(event) => {
          event.preventDefault();
          if (notes === null || busy) return;
          setBusy(true);
          api
            .put<PlaceNotes>(`/memory/channels/${encodeURIComponent(channelId)}`, {
              workspaceId,
              notes,
            })
            .then(props.close, (failed: unknown) => {
              setBusy(false);
              setError(reasonOf(failed));
            });
        }}
      >
        <Layout
          header={<DialogHeader title="Notes" onOpenChange={closeIf} />}
          content={
            <LayoutContent>
              <div className="flex flex-col gap-4">
                <TextArea
                  label="Notes"
                  isLabelHidden
                  value={notes ?? ""}
                  rows={10}
                  isDisabled={notes === null || busy}
                  placeholder={notes === null ? "" : "What the agent remembers here."}
                  onChange={(value) => {
                    setNotes(value);
                    setError(null);
                  }}
                />
                {error === null ? null : <Banner status="error" title={error} role="alert" />}
              </div>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <div className="flex justify-end gap-2">
                <Button label="Cancel" variant="secondary" onClick={props.close} />
                <Button
                  label="Save"
                  variant="primary"
                  type="submit"
                  isDisabled={notes === null || busy}
                />
              </div>
            </LayoutFooter>
          }
        />
      </form>
    </Dialog>
  );
}
