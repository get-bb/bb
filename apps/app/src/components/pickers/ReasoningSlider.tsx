import { useState, type RefObject } from "react";
import {
  compareReasoningLevels,
  isStandardReasoningLevel,
  type ProviderOptionDescriptor,
  type ReasoningLevel,
} from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import type { PickerOption } from "@bb/shared-ui/option-picker";
import { cn } from "@bb/shared-ui/lib/utils";
import { ReasoningRow } from "./ReasoningSelector";

type Choice = PickerOption<ReasoningLevel>;
interface SliderChoices {
  steps: Choice[];
  mode: (Choice & { iconName: string }) | undefined;
}

export function reasoningSliderChoices(
  options: readonly Choice[],
  value: ReasoningLevel,
  declared: readonly ProviderOptionDescriptor[] | undefined,
): SliderChoices | null {
  if (!options.some((option) => option.value === value)) return null;
  const steps: Choice[] = [];
  let mode: SliderChoices["mode"];
  for (const option of options) {
    const iconName = declared?.find((level) => level.id === option.value)?.icon;
    if (iconName) {
      if (mode) return null;
      mode = { ...option, iconName };
    } else if (isStandardReasoningLevel(option.value)) {
      steps.push(option);
    } else {
      return null;
    }
  }
  if (steps.length < 2) return null;
  steps.sort((a, b) => compareReasoningLevels(a.value, b.value));
  return { steps, mode };
}

export function ReasoningSlider({
  choices: { steps, mode },
  value,
  previousEffort,
  triggerRef,
  disabled,
  onSelect,
  onOpen,
}: {
  choices: SliderChoices;
  value: ReasoningLevel;
  previousEffort: ReasoningLevel | undefined;
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
  onSelect: (value: ReasoningLevel) => void;
  onOpen: () => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const activeMode = mode?.value === value;
  const selected = steps.findIndex(
    (option) => option.value === (activeMode ? previousEffort : value),
  );
  const current =
    selected < 0
      ? Math.max(
          0,
          steps.findIndex((option) => option.value === "medium"),
        )
      : selected;
  const index = dragIndex ?? current;
  const selectedMode = activeMode && dragIndex === null;
  const label = selectedMode ? mode.label : steps[index].label;
  const position = (step: number) => (step / (steps.length - 1)) * 100 + "%";
  const selectStep = (step: number) => {
    const choice = steps[step];
    if (!disabled && choice && choice.value !== value) onSelect(choice.value);
  };
  return (
    <ReasoningRow
      label={label}
      triggerRef={triggerRef}
      disabled={disabled}
      onOpen={onOpen}
    >
      <div
        className={cn(
          "flex items-center gap-2 px-2 pb-1",
          disabled && "opacity-50",
        )}
      >
        <div className="relative flex h-8 min-w-0 flex-1 items-center max-md:pointer-coarse:h-10">
          <input
            type="range"
            min={0}
            max={steps.length - 1}
            step={1}
            value={index}
            disabled={disabled}
            aria-label="Reasoning effort"
            aria-valuetext={
              selectedMode
                ? `${mode.label} active; adjust to change effort`
                : label
            }
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight")
                event.stopPropagation();
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragIndex(current);
            }}
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber;
              if (dragIndex === null) selectStep(next);
              else setDragIndex(next);
            }}
            onPointerUp={(event) => {
              if (dragIndex !== null)
                selectStep(event.currentTarget.valueAsNumber);
              setDragIndex(null);
            }}
            onPointerCancel={() => setDragIndex(null)}
            onBlur={() => setDragIndex(null)}
            className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer touch-none opacity-0 disabled:cursor-default"
          />
          <div
            aria-hidden
            className={cn(
              "relative w-full rounded-full bg-foreground/10 px-2.5 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2",
              selectedMode && "opacity-50",
            )}
          >
            <div className="relative h-5">
              {!selectedMode ? (
                <div
                  className="absolute inset-y-0 -left-2.5 rounded-full bg-primary"
                  style={{ width: `calc(${position(index)} + 1.25rem)` }}
                >
                  <span className="absolute inset-y-0.5 right-0.5 aspect-square rounded-full bg-primary-foreground" />
                </div>
              ) : null}
              {steps.map((step, i) =>
                !selectedMode && i === index ? null : (
                  <span
                    key={step.value}
                    className={cn(
                      "absolute top-1/2 size-1 -translate-1/2 rounded-full",
                      !selectedMode && i < index
                        ? "bg-primary-foreground/60"
                        : "bg-foreground/35",
                    )}
                    style={{ left: position(i) }}
                  />
                ),
              )}
            </div>
          </div>
        </div>
        {mode ? (
          <button
            type="button"
            title={mode.label}
            aria-pressed={activeMode}
            aria-description={mode.description}
            disabled={disabled}
            onClick={() =>
              activeMode ? selectStep(current) : onSelect(mode.value)
            }
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/10 hover:bg-foreground/20 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground max-md:pointer-coarse:size-9"
          >
            <Icon
              name={mode.iconName}
              className="size-4 max-md:pointer-coarse:size-5"
              aria-hidden
            />
            <span className="sr-only">{mode.label}</span>
          </button>
        ) : null}
      </div>
    </ReasoningRow>
  );
}
