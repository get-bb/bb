// The custom snooze dialog itself, loaded only when someone asks for a custom snooze: its date
// and time fields are not part of the first load.
import { useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import type { ISODateString } from "@astryxdesign/core/Calendar";
import { DateInput } from "@astryxdesign/core/DateInput";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { TimeInput, type ISOTimeString } from "@astryxdesign/core/TimeInput";
import {
  localSnoozeDate,
  localSnoozeTime,
  resolveCustomSnooze,
  type CustomSnoozeInput,
} from "~/model/state/threadSettled";
import { weekStartsOn } from "../timestampFormat";

export type SnoozeChoice = { readonly snoozedUntil: string };

const UNIT_OPTIONS = [
  { value: "minutes", label: "Minutes" },
  { value: "hours", label: "Hours" },
  { value: "days", label: "Days" },
];

export default function CustomSnoozeDialog({
  finish,
}: {
  finish: (choice: SnoozeChoice | null) => void;
}) {
  const [initial] = useState(() => new Date(Date.now() + 3_600_000));
  const [mode, setMode] = useState<CustomSnoozeInput["mode"]>("date");
  const [date, setDate] = useState(() => localSnoozeDate(initial));
  const [time, setTime] = useState(() => localSnoozeTime(initial));
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
  const [error, setError] = useState<string | null>(null);
  const input: CustomSnoozeInput =
    mode === "date" ? { mode, date, time } : { mode, amount, unit };
  const close = () => finish(null);
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
      purpose="form"
      width={400}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          const snoozedUntil = resolveCustomSnooze(input, new Date());
          if (!snoozedUntil) {
            setError(
              mode === "date"
                ? "Choose a valid date and time in the future."
                : "Enter a positive duration.",
            );
            return;
          }
          finish({ snoozedUntil });
        }}
      >
        <Layout
          header={
            <DialogHeader
              title="Custom snooze"
              subtitle="Choose when snoozed threads return to your inbox."
              onOpenChange={(open) => {
                if (!open) close();
              }}
            />
          }
          content={
            <LayoutContent>
              <div className="flex flex-col gap-4">
                <SegmentedControl
                  label="Schedule type"
                  layout="fill"
                  value={mode}
                  onChange={(value) => {
                    if (value === "date" || value === "duration")
                      setMode(value);
                    setError(null);
                  }}
                >
                  <SegmentedControlItem value="date" label="Date and time" />
                  <SegmentedControlItem value="duration" label="Duration" />
                </SegmentedControl>
                {mode === "date" ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <DateInput
                      label="Date"
                      isRequired
                      value={date === "" ? undefined : (date as ISODateString)}
                      min={localSnoozeDate(new Date()) as ISODateString}
                      {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
                      onChange={(value) => {
                        setDate(value ?? "");
                        setError(null);
                      }}
                    />
                    <TimeInput
                      label="Time"
                      isRequired
                      value={time === "" ? undefined : (time as ISOTimeString)}
                      onChange={(value) => {
                        setTime(value ?? "");
                        setError(null);
                      }}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <NumberInput
                      label="Snooze for"
                      isRequired
                      hasNumberSteppers
                      min={0}
                      step={1}
                      value={amount === "" ? null : Number(amount)}
                      onChange={(value) => {
                        setAmount(Number.isFinite(value) ? String(value) : "");
                        setError(null);
                      }}
                    />
                    <Selector
                      presentation="adaptive"
                      label="Unit"
                      options={UNIT_OPTIONS}
                      value={unit}
                      onChange={(value) => {
                        if (
                          value === "minutes" ||
                          value === "hours" ||
                          value === "days"
                        )
                          setUnit(value);
                        setError(null);
                      }}
                    />
                  </div>
                )}
                {error ? (
                  <Banner status="error" title={error} role="alert" />
                ) : null}
              </div>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <div className="flex justify-end gap-2">
                <Button label="Cancel" variant="secondary" onClick={close} />
                <Button label="Snooze" variant="primary" type="submit" />
              </div>
            </LayoutFooter>
          }
        />
      </form>
    </Dialog>
  );
}
