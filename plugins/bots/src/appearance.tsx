import { type CSSProperties, useId, useState } from "react";
import { generatedLook, type Look } from "./contract.js";
import { SoftArt, forms, hues } from "./soft-art.js";
import "./appearance.css";

type SpriteStyle = CSSProperties & { "--bots-offset": string };
type StageStyle = CSSProperties & { "--bots-accent": string };

const moves = ["Still", "Blink", "Float", "Hop"];
const expressions = ["Bright", "Happy", "Dreamy", "Curious"];
const characters = forms.map(([name]) => name);
const colors = hues.map(([name, , soft]) => ({ name, tone: soft }));

export function Sprite({
  look,
  small = false,
  phase = 0,
}: {
  look: Look;
  small?: boolean;
  phase?: number;
}) {
  const timing: SpriteStyle = { "--bots-offset": `${-phase}s` };
  return (
    <svg
      aria-hidden="true"
      className="bots-sprite"
      data-motion={moves[look[3]]}
      style={timing}
      viewBox="0 0 100 100"
    >
      <SoftArt look={look} small={small} />
    </svg>
  );
}

function Icon({ path }: { path: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function openDialog(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.open = true;
  return () => dialog.close?.();
}

function shuffled(): Look {
  const pick = (choices: { length: number }) =>
    Math.floor(Math.random() * choices.length);
  return [pick(characters), pick(hues), pick(expressions), pick(moves)];
}

export function AppearanceEditor({
  threadId,
  title,
  look,
  onSave,
  onClose,
}: {
  threadId: string;
  title: string;
  look: Look;
  onSave: (look: Look) => Promise<void>;
  onClose: () => void;
}) {
  const heading = useId();
  const [draft, setDraft] = useState(look);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [, color, face] = draft;
  const stage: StageStyle = {
    position: "relative",
    "--bots-accent": colors[color].tone,
  };
  function update(next: Look) {
    setError("");
    setDraft(next);
  }
  async function save() {
    setSaving(true);
    setError("");
    try {
      await onSave(draft);
    } catch (reason) {
      setSaving(false);
      setError(
        reason instanceof Error && reason.message
          ? reason.message
          : "Could not save appearance. Please try again.",
      );
      return;
    }
    onClose();
  }
  function choices(
    label: string,
    slot: 0 | 1 | 2 | 3,
    names: readonly string[],
  ) {
    const kind = slot === 0 ? "characters" : slot === 1 ? "colors" : "segments";
    return (
      <section>
        <h3>{label}</h3>
        <div role="group" aria-label={label} className={`bots-${kind}`}>
          {names.map((name, i) => (
            <button
              type="button"
              key={name}
              title={name}
              aria-label={name}
              aria-pressed={draft[slot] === i}
              onClick={() => {
                const next: Look = [...draft];
                next[slot] = i;
                update(next);
              }}
            >
              {slot === 0 ? (
                <Sprite look={[i, color, face, 0]} />
              ) : slot === 1 ? (
                <span style={{ backgroundColor: colors[i].tone }}>
                  {color === i && <Icon path="M5 12l4.5 4.5L19 7" />}
                </span>
              ) : (
                name
              )}
            </button>
          ))}
        </div>
      </section>
    );
  }
  return (
    <dialog
      className="bots-editor"
      aria-labelledby={heading}
      ref={openDialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (!saving && event.target === event.currentTarget) onClose();
      }}
    >
      <fieldset disabled={saving}>
        <header>
          <h2 id={heading}>Bot appearance</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            <Icon path="M6 6l12 12M6 18L18 6" />
          </button>
        </header>
        <div className="bots-stage" style={stage}>
          <div className="bots-preview">
            <Sprite look={draft} />
          </div>
          <button
            type="button"
            title="Shuffle look"
            aria-label="Shuffle look"
            onClick={() => update(shuffled())}
          >
            <Icon path="M3 6Q3 3 6 3H18Q21 3 21 6V18Q21 21 18 21H6Q3 21 3 18Z M7.5 7.5h.3m8.7 0h.3M12 12h.3M7.5 16.5h.3m8.7 0h.3" />
          </button>
          <div className="bots-chip">
            <Sprite look={draft} small />
            <strong>{title}</strong>
          </div>
        </div>
        {choices("Character", 0, characters)}
        {choices(
          "Color",
          1,
          colors.map((item) => item.name),
        )}
        {choices("Expression", 2, expressions)}
        {choices("Motion", 3, moves)}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={() => update(generatedLook(threadId))}>
            Reset
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </fieldset>
    </dialog>
  );
}
