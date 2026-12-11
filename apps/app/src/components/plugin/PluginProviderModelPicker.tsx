import {
  reconcileServiceTier,
  type ProviderOptionDescriptor,
  type SessionOptionSelections,
  type SessionOptionValue,
} from "@bb/domain";
import { useCallback, useEffect, useMemo } from "react";
import type {
  ExperimentalProviderModelPickerProps,
  ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk";
import { ModelReasoningPicker } from "@/components/pickers/ModelReasoningPicker";
import {
  buildSessionOptionMenuSections,
  declaredSessionOptionViews,
  sessionOptionViewSelections,
  splitSessionOptionsByPlacement,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import {
  formatModelLabel,
  useThreadCreationOptions,
} from "@/hooks/useThreadCreationOptions";
import { resolvePluginExecutionRouting } from "./plugin-execution-routing";

const NO_SESSION_OPTION_CHOICES: SessionOptionChoices = {};
const NO_SESSION_OPTION_SELECTIONS: SessionOptionSelections = {};

function executionKey(value: ExperimentalProviderModelPickerValue): string {
  return [
    value.providerId,
    value.model,
    value.reasoningLevel,
    value.serviceTier ?? "",
  ].join("\0");
}

function normalizedSessionOptions(
  options: SessionOptionSelections | undefined,
): SessionOptionSelections | undefined {
  return options !== undefined && Object.keys(options).length > 0
    ? options
    : undefined;
}

function selectionKey(
  value: ExperimentalProviderModelPickerValue,
  includeSessionOptions: boolean,
): string {
  if (!includeSessionOptions) {
    return executionKey(value);
  }
  const options = normalizedSessionOptions(value.sessionOptions);
  return options === undefined
    ? executionKey(value)
    : `${executionKey(value)}\0${JSON.stringify(
        Object.entries(options).sort(([left], [right]) =>
          left.localeCompare(right),
        ),
      )}`;
}

export function PluginProviderModelPicker({
  value,
  onChange,
  routing,
  allowProviderChange = true,
  align = "start",
  disabled,
  mixed = false,
  showSessionOptions = false,
  className,
}: ExperimentalProviderModelPickerProps) {
  const resolvedRouting = useMemo(
    () => resolvePluginExecutionRouting(routing),
    [routing],
  );
  const controlledKey = `${resolvedRouting.key}\0${executionKey(value)}`;
  const controller = useThreadCreationOptions({
    scope: "component-local",
    initialProviderId: value.providerId,
    initialModel: value.model,
    initialReasoningLevel: value.reasoningLevel,
    initialServiceTier: value.serviceTier,
    sessionOptionSelections: showSessionOptions
      ? (value.sessionOptions ?? NO_SESSION_OPTION_SELECTIONS)
      : NO_SESSION_OPTION_SELECTIONS,
    resetKey: controlledKey,
    resolveProviderRouting: () => resolvedRouting.routing,
  });
  const pickerSessionOptions = useMemo(
    () =>
      showSessionOptions
        ? splitSessionOptionsByPlacement(
            declaredSessionOptionViews(
              controller.declaredSessionOptions,
              controller.sessionOptionSelections,
              controller.activeModel?.sessionOptions ?? [],
            ),
          ).picker
        : [],
    [
      controller.activeModel?.sessionOptions,
      controller.declaredSessionOptions,
      controller.sessionOptionSelections,
      showSessionOptions,
    ],
  );
  const sessionOptionValues = useMemo(
    () =>
      sessionOptionViewSelections(
        pickerSessionOptions,
        NO_SESSION_OPTION_CHOICES,
      ),
    [pickerSessionOptions],
  );
  const agentSections = useMemo(
    () =>
      buildSessionOptionMenuSections(
        pickerSessionOptions,
        NO_SESSION_OPTION_CHOICES,
      ),
    [pickerSessionOptions],
  );

  const emit = useCallback(
    (
      next: Omit<ExperimentalProviderModelPickerValue, "sessionOptions">,
      nextSessionOptions: SessionOptionSelections = sessionOptionValues,
    ) => {
      const normalized = showSessionOptions
        ? normalizedSessionOptions(nextSessionOptions)
        : undefined;
      const emitted: ExperimentalProviderModelPickerValue =
        normalized === undefined
          ? next
          : { ...next, sessionOptions: normalized };
      if (
        selectionKey(emitted, showSessionOptions) !==
        selectionKey(value, showSessionOptions)
      ) {
        onChange(emitted);
      }
    },
    [onChange, sessionOptionValues, showSessionOptions, value],
  );

  useEffect(() => {
    if (
      mixed ||
      !controller.modelCatalogIsVerified ||
      controller.selectedModel.length === 0
    ) {
      return;
    }
    emit({
      providerId: controller.selectedProviderId,
      model: controller.selectedModel,
      reasoningLevel: controller.reasoningLevel,
      ...(controller.serviceTier === undefined
        ? {}
        : { serviceTier: controller.serviceTier }),
    });
  }, [
    controller.modelCatalogIsVerified,
    controller.reasoningLevel,
    controller.selectedModel,
    controller.selectedProviderId,
    controller.serviceTier,
    emit,
    mixed,
  ]);

  const handleModelChange = useCallback(
    (model: string) => {
      if (!controller.modelCatalogIsVerified) return;
      controller.setSelectedModel(model);
      if (mixed) {
        const normalized = showSessionOptions
          ? normalizedSessionOptions(sessionOptionValues)
          : undefined;
        onChange({
          providerId: controller.selectedProviderId,
          model,
          reasoningLevel: controller.reasoningLevel,
          ...(controller.serviceTier === undefined
            ? {}
            : { serviceTier: controller.serviceTier }),
          ...(normalized === undefined ? {} : { sessionOptions: normalized }),
        });
      }
    },
    [controller, mixed, onChange, sessionOptionValues, showSessionOptions],
  );
  const handleReasoningChange = useCallback(
    (
      reasoningLevel: ExperimentalProviderModelPickerValue["reasoningLevel"],
    ) => {
      if (!controller.modelCatalogIsVerified) return;
      emit({
        providerId: controller.selectedProviderId,
        model: controller.selectedModel,
        reasoningLevel,
        ...(controller.serviceTier === undefined
          ? {}
          : { serviceTier: controller.serviceTier }),
      });
    },
    [controller, emit],
  );
  const handleServiceTierChange = useCallback(
    (
      serviceTier: NonNullable<
        ExperimentalProviderModelPickerValue["serviceTier"]
      >,
    ) => {
      if (
        !controller.modelCatalogIsVerified ||
        !controller.supportsServiceTier
      ) {
        return;
      }
      emit({
        providerId: controller.selectedProviderId,
        model: controller.selectedModel,
        reasoningLevel: controller.reasoningLevel,
        serviceTier,
      });
    },
    [controller, emit],
  );
  const handleAgentOptionChange = useCallback(
    (optionId: string, optionValue: SessionOptionValue) => {
      if (!controller.modelCatalogIsVerified) return;
      emit(
        {
          providerId: controller.selectedProviderId,
          model: controller.selectedModel,
          reasoningLevel: controller.reasoningLevel,
          ...(controller.serviceTier === undefined
            ? {}
            : { serviceTier: controller.serviceTier }),
        },
        { ...sessionOptionValues, [optionId]: optionValue },
      );
    },
    [controller, emit, sessionOptionValues],
  );
  const handleProviderPreviewResolved = useCallback(
    (selection: {
      providerId: string;
      model: string;
      reasoningLevel: ExperimentalProviderModelPickerValue["reasoningLevel"];
      supportsServiceTier: boolean;
      serviceTierOptions: readonly ProviderOptionDescriptor[];
      sessionOptions: SessionOptionSelections;
    }) => {
      emit(
        {
          providerId: selection.providerId,
          model: selection.model,
          reasoningLevel: selection.reasoningLevel,
          ...(selection.supportsServiceTier && value.serviceTier !== undefined
            ? {
                serviceTier: reconcileServiceTier(
                  value.serviceTier,
                  selection.serviceTierOptions,
                ),
              }
            : {}),
        },
        selection.sessionOptions,
      );
    },
    [emit, value.serviceTier],
  );

  return (
    <ModelReasoningPicker
      providerOptions={controller.providerOptions}
      providerRouting={controller.executionOptionsRouting}
      selectedProviderId={controller.selectedProviderId}
      onSelectedProviderChange={allowProviderChange ? () => {} : undefined}
      onProviderPreviewResolved={
        allowProviderChange ? handleProviderPreviewResolved : undefined
      }
      requireVerifiedProviderPreview={allowProviderChange}
      hasMultipleProviders={controller.hasMultipleProviders}
      modelValue={controller.selectedModel}
      modelOptions={controller.modelOptions}
      moreModelOptions={controller.moreModelOptions}
      modelIsLoading={controller.isLoadingModels}
      modelLoadFailed={controller.modelLoadFailed}
      modelLoadError={controller.modelLoadError}
      onModelChange={handleModelChange}
      formatModelLabel={formatModelLabel}
      reasoningValue={controller.reasoningLevel}
      reasoningOptions={controller.reasoningOptions}
      reasoningIsLoading={controller.isLoadingReasoning}
      onReasoningChange={handleReasoningChange}
      serviceTierValue={controller.serviceTier}
      serviceTierOptions={controller.serviceTierOptions}
      onServiceTierChange={handleServiceTierChange}
      serviceTierSupportByProvider={controller.serviceTierSupportByProvider}
      agentSections={agentSections}
      onAgentOptionChange={handleAgentOptionChange}
      commandShortcutsEnabled={false}
      align={align}
      disabled={disabled}
      mixed={mixed}
      className={className}
    />
  );
}
