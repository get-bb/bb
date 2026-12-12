import {
  createElement,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ComponentType,
} from "react";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk";
import type { Interaction, InteractionProps } from "../slot-contracts.js";
import { wireInput } from "../service.js";

type Cancel = Pick<PluginPendingInteractionProps, "cancel">;
function fallback({ cancel }: Cancel) {
  return createElement(
    "button",
    { type: "button", onClick: () => void cancel().catch(() => {}) },
    "Cancel",
  );
}
type Parsed = { valid: true; value: unknown } | { valid: false };
const failed: Parsed = { valid: false };
function parse(
  contract: Interaction,
  payload: unknown,
): Parsed | Promise<Parsed> {
  try {
    const result = contract.input["~standard"].validate(
      structuredClone(payload),
    );
    const parsed = (value: {
      issues?: readonly unknown[];
      value?: unknown;
    }): Parsed => (value.issues ? failed : { valid: true, value: value.value });
    return "then" in result
      ? Promise.resolve(result).then(parsed, () => failed)
      : parsed(result);
  } catch {
    return failed;
  }
}
export function interactionRenderer(
  contract: Interaction,
  Card: ComponentType<InteractionProps<Interaction>>,
  Invalid: ComponentType<Cancel> = fallback,
) {
  return function Renderer({
    interaction,
    submit,
    cancel,
  }: PluginPendingInteractionProps) {
    const live = useRef<string | null>(null);
    const id = interaction.id;
    useEffect(() => {
      live.current = id;
      return () => {
        live.current = null;
      };
    }, [id]);
    const payload = interaction.payload;
    const validation = useMemo(() => parse(contract, payload), [payload]);
    const [completed, setCompleted] = useState<{
      source: Promise<Parsed>;
      result: Parsed;
    }>();
    useEffect(() => {
      if (!("then" in validation)) return;
      let active = true;
      void validation.then((result) => {
        if (active) setCompleted({ source: validation, result });
      });
      return () => {
        active = false;
      };
    }, [validation]);
    const parsed =
      "then" in validation
        ? completed?.source === validation
          ? completed.result
          : undefined
        : validation;
    if (!parsed) return createElement(fallback, { cancel });
    if (!parsed.valid) return createElement(Invalid, { cancel });
    return createElement(Card, {
      interaction: { ...interaction, payload: parsed.value },
      cancel,
      async submit(value: unknown) {
        const wire = wireInput(value, contract.id);
        const result = contract.output["~standard"].validate(
          structuredClone(wire),
        );
        const checked = "then" in result ? await result : result;
        if (checked.issues)
          throw new TypeError(
            checked.issues[0]?.message ?? "Invalid interaction output",
          );
        if (live.current !== id) throw new Error("Interaction closed");
        return submit(wire);
      },
    });
  };
}
