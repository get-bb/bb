/**
 * Do Code's own: what the workspace's agents remember (`plugins/memory`): its notes, which are
 * put into every thread's prompt, and the places it knows: the server's memory, which every
 * thread here reads.
 */
import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { TextArea } from "@astryxdesign/core/TextArea";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";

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
    .toSorted((a, b) => (b.place.touchedAt ?? 0) - (a.place.touchedAt ?? 0) || b.index - a.index)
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
  return <DoCodeSettingsPage scope="workspace">{() => <MemoryPage />}</DoCodeSettingsPage>;
}

function MemoryPage() {
  const memory = useApiQuery("memory", (signal) => api.get<Memory>("/memory", { signal }));
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
    return memory.error === null ? (
      <SettingsEmptyRow>Loading</SettingsEmptyRow>
    ) : (
      <SettingsError>{memory.error.message}</SettingsError>
    );
  }
  const notes = draft ?? value.notes;
  return (
    <>
      <SettingsNote>
        What agents here remember from one thread to the next. Agents write it themselves as they
        learn; you can correct it. Everyone's threads here read it.
      </SettingsNote>
      <SettingsSection title="Notes">
        <div className="flex flex-col gap-2 px-3 py-3 sm:px-4">
          <TextArea
            label="Notes"
            isLabelHidden
            value={notes}
            rows={8}
            isDisabled={saving}
            onChange={setDraft}
            placeholder="Nothing remembered yet."
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground" data-docode-memory-used>
              {notes.length}/{value.limits.notes} characters
            </span>
            <Button
              size="sm"
              variant="primary"
              label="Save notes"
              isDisabled={saving || draft === null || draft === value.notes}
              onClick={() => void change(() => api.put<Memory>("/memory/notes", { notes }))}
            />
          </div>
        </div>
      </SettingsSection>
      <SettingsSection title="Places">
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
                  <Button
                    size="sm"
                    variant="ghost"
                    label={`Forget ${place.name}`}
                    isDisabled={saving}
                    onClick={() =>
                      void change(() =>
                        api.delete<Memory>(`/memory/places/${encodeURIComponent(place.name)}`),
                      )
                    }
                  >
                    Forget
                  </Button>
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
