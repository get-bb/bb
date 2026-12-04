/**
 * Do Code's own: what the workspace's agents remember (`plugins/memory`): its notes, which are
 * put into every thread's prompt, and the places it knows: the server's memory, which every
 * thread here reads and only the owner changes; and the person's own, which goes with the
 * threads she starts and is hers to change.
 */
import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { TextArea } from "@astryxdesign/core/TextArea";

import { api, errorMessage, useApiQuery, type ApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";
import type { DoCodeMe } from "./me";

/** `Place` and `Memory` in `plugins/memory/contract.ts`. */
interface Place {
  readonly name: string;
  readonly machine?: string;
  readonly path?: string;
  readonly clone?: string;
  readonly base?: string;
  readonly setup?: string;
  readonly notes?: string;
  /** When it was last saved, changed or used to start work. */
  readonly touchedAt?: number;
}
interface Memory {
  readonly notes: string;
  readonly places: ReadonlyArray<Place>;
  readonly limits: { readonly notes: number };
}

/** Newest first, as agents search them: a place with no time is older than any with one. */
function byRecency(places: ReadonlyArray<Place>): Place[] {
  return places
    .map((place, index) => ({ place, index }))
    .toSorted(
      (a, b) =>
        (b.place.touchedAt ?? 0) - (a.place.touchedAt ?? 0) ||
        b.index - a.index,
    )
    .map(({ place }) => place);
}

/** Where a place is and what is known of it, in one line of sentences. */
export function placeLine(place: Place): string {
  const where = [place.machine, place.path].filter(Boolean).join(": ");
  const parts = [
    where,
    place.clone === undefined ? "" : `Clone ${place.clone}`,
    place.base === undefined ? "" : `Base ${place.base}`,
    place.setup === undefined ? "" : `Setup: ${place.setup}`,
    place.notes ?? "",
  ]
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter((part) => part !== "");
  return parts.length === 0 ? "" : `${parts.join(". ")}.`;
}

export function MemorySettings() {
  return (
    <DoCodeSettingsPage
      scope="workspace"
      yours="Your own memory is yours to change, below."
    >
      {(state) => (
        <>
          <SettingsNote>
            What agents here remember from one thread to the next. Agents write
            it themselves as they learn; you can correct it. Everyone's threads
            read the workspace's; yours goes with the threads you start.
          </SettingsNote>
          <MemoryPart state={state} scope="workspace" />
          <MemoryPart state={state} scope="person" />
        </>
      )}
    </DoCodeSettingsPage>
  );
}

type Whose = "workspace" | "person";

/** What a call says of whose memory it means: nothing for the workspace's, the default. */
const whose = (scope: Whose): ApiQuery => (scope === "person" ? { scope } : {});

/**
 * One memory's notes and places: the workspace's, which only the owner changes, or the person's
 * own (`scope: "person"`), which are hers whoever she is.
 */
function MemoryPart({
  state,
  scope,
}: {
  readonly state: DoCodeMe;
  readonly scope: Whose;
}) {
  const memory = useApiQuery(`memory:${scope}`, (signal) =>
    api.get<Memory>("/memory", { query: whose(scope), signal }),
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const reason = scope === "workspace" ? state.ownerOnlyReason : null;
  const titles =
    scope === "workspace"
      ? { notes: "Notes", places: "Places" }
      : { notes: "Your notes", places: "Your places" };
  const saved = memory.data?.notes;
  useEffect(() => setDraft(null), [saved]);
  const change = async (action: () => Promise<Memory>) => {
    setSaving(true);
    setError(null);
    try {
      memory.setData(await action());
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };
  const value = memory.data;
  if (value === undefined) {
    return (
      <SettingsSection title={titles.notes}>
        {memory.error === null ? (
          <SettingsEmptyRow>Loading</SettingsEmptyRow>
        ) : (
          <SettingsError>{memory.error.message}</SettingsError>
        )}
      </SettingsSection>
    );
  }
  const notes = draft ?? value.notes;
  return (
    <>
      <SettingsSection title={titles.notes}>
        <div
          className="flex flex-col gap-2 px-3 py-3 sm:px-4"
          data-docode-memory={scope}
        >
          <TextArea
            label={titles.notes}
            isLabelHidden
            value={notes}
            rows={scope === "workspace" ? 8 : 5}
            isDisabled={saving || reason !== null}
            onChange={setDraft}
            placeholder="Nothing remembered yet."
          />
          <div className="flex items-center justify-between gap-3">
            <span
              className="text-xs text-muted-foreground"
              data-docode-memory-used
            >
              {notes.length}/{value.limits.notes} characters
            </span>
            <DisabledReason reason={reason}>
              <Button
                size="sm"
                variant="primary"
                label={scope === "workspace" ? "Save notes" : "Save your notes"}
                isDisabled={
                  saving ||
                  draft === null ||
                  draft === value.notes ||
                  reason !== null
                }
                onClick={() =>
                  void change(() =>
                    api.put<Memory>("/memory/notes", {
                      ...whose(scope),
                      notes,
                    }),
                  )
                }
              >
                Save notes
              </Button>
            </DisabledReason>
          </div>
        </div>
      </SettingsSection>
      <SettingsSection title={titles.places}>
        {value.places.length === 0 ? (
          <SettingsEmptyRow>No places remembered yet.</SettingsEmptyRow>
        ) : (
          <SettingsList>
            {byRecency(value.places).map((place) => (
              <ListItem
                key={place.name}
                data-docode-place={place.name}
                label={place.name}
                description={placeLine(place)}
                endContent={
                  <DisabledReason reason={reason}>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={`Forget ${place.name}`}
                      isDisabled={saving || reason !== null}
                      onClick={() =>
                        void change(() =>
                          api.delete<Memory>(
                            `/memory/places/${encodeURIComponent(place.name)}`,
                            {
                              query: whose(scope),
                            },
                          ),
                        )
                      }
                    >
                      Forget
                    </Button>
                  </DisabledReason>
                }
              />
            ))}
          </SettingsList>
        )}
      </SettingsSection>
      <SettingsError>{error}</SettingsError>
    </>
  );
}
