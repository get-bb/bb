// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  SystemExecutionOptionsResponse,
  SystemProviderStatesResponse,
} from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import type { ProviderModelCatalogScope } from "@bb/domain";
import type { QueryClient } from "@tanstack/react-query";
import {
  hostsQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
} from "./queries/query-keys";
import { getProjectScopedStorageKey } from "@/lib/project-scoped-storage";
import { useThreadCreationOptions } from "./useThreadCreationOptions";
import {
  providerListCacheKey,
  writeCachedProviderList,
} from "@/lib/provider-list-cache";
import { createDeferredPromise } from "@bb/test-helpers";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import {
  modelCatalogCacheKey,
  readCachedModelCatalog,
} from "@/lib/model-catalog-cache";

const PROJECT_ID = "proj_prompt_defaults";
const GLOBAL_PROVIDER_ID = "global-provider";
const PROJECT_PROVIDER_ID = "project-provider";

vi.mock("@/lib/sdk", async () => ({
  BbHttpError: (await import("@bb/sdk/browser")).BbHttpError,
  sdk: {
    system: {
      executionOptions: vi.fn(),
      providerStates: vi.fn(),
    },
  },
}));

function readyProviderStates(providerId: string): SystemProviderStatesResponse {
  return {
    providers: [
      {
        providerId,
        displayName: providerId,
        status: "ready",
        statusMessage: null,
        planLabel: null,
        accountEmail: null,
        installedVersion: null,
        minimumSupportedVersion: null,
        canInstall: false,
        canUpdate: false,
        loginCommand: null,
        localLoginCommand: null,
        internal_DO_NOT_USE_guidedSignIn: false,
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    ],
  };
}

function seedDeclaredCatalogScope(
  queryClient: QueryClient,
  providerId: string,
  modelCatalogScope: ProviderModelCatalogScope,
): void {
  const template = executionOptionsResponse().providers[0];
  if (template === undefined) {
    throw new Error("fixture has no provider to clone");
  }
  queryClient.setQueryData(
    systemProvidersQueryKey({
      capability: null,
      environmentId: null,
      hostId: null,
    }),
    [
      {
        ...template,
        id: providerId,
        capabilities: { ...template.capabilities, modelCatalogScope },
      },
    ],
  );
}

function rememberedProviders() {
  const base = executionOptionsResponse().providers;
  const template = base[0];
  if (template === undefined) {
    throw new Error("execution-options fixture has no provider");
  }
  return [
    {
      ...template,
      id: "codex",
      displayName: "Codex",
      logoUrl: "/api/v1/system/providers/codex/logo",
    },
    ...base,
  ];
}

function executionOptionsResponse(): SystemExecutionOptionsResponse {
  return {
    providers: [
      makeProviderInfo({
        id: GLOBAL_PROVIDER_ID,
        displayName: "Global Provider",
        logoUrl: null,
        maintenance: { health: true, usage: true, installation: false },
        composerActions: [
          { kind: "skills", trigger: "/" },
          {
            kind: "plan",
            command: { trigger: "/", name: "plan", trailingText: " " },
          },
        ],
        capabilities: {
          supportsThreadArchive: true,
          supportsThreadRename: true,
          supportsServiceTier: true,
          supportsNativeUserQuestion: true,
          supportsFork: true,
          supportsSessionRewind: true,
          modelCatalogScope: "workspace",
          permissionModes: ["accept-edits", "auto", "full"],
        },
      }),
      makeProviderInfo({
        id: PROJECT_PROVIDER_ID,
        displayName: "Project Provider",
        logoUrl: null,
        maintenance: { health: true, usage: true, installation: false },
        composerActions: [{ kind: "skills", trigger: "/" }],
        capabilities: {
          supportsThreadArchive: true,
          supportsThreadRename: true,
          supportsServiceTier: true,
          supportsNativeUserQuestion: true,
          supportsFork: true,
          supportsSessionRewind: true,
          modelCatalogScope: "workspace",
          permissionModes: ["accept-edits", "auto", "full"],
        },
      }),
    ],
    models: [
      {
        id: "global-model",
        model: "global-model",
        displayName: "Global Model",
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: true,
      },
      {
        id: "project-model",
        model: "project-model",
        displayName: "Project Model",
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: false,
      },
    ],
    selectedOnlyModels: [],
    permissionCeiling: "full",
    modelLoadError: null,
  };
}

function providerExecutionOptionsResponse(
  providerId: string | undefined,
): SystemExecutionOptionsResponse {
  const base = executionOptionsResponse();
  const isProjectProvider = providerId === PROJECT_PROVIDER_ID;
  const modelPrefix = isProjectProvider ? "project" : "global";
  return {
    ...base,
    models: [
      {
        id: `${modelPrefix}-default`,
        model: `${modelPrefix}-default`,
        displayName: `${modelPrefix} default`,
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "" },
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: isProjectProvider ? "high" : "low",
        isDefault: true,
      },
      {
        id: `${modelPrefix}-remembered`,
        model: `${modelPrefix}-remembered`,
        displayName: `${modelPrefix} remembered`,
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: false,
      },
    ],
  };
}

function daybreakExecutionOptionsResponse(
  providerId: string | undefined,
): SystemExecutionOptionsResponse {
  const response = providerExecutionOptionsResponse(providerId);
  if (providerId === PROJECT_PROVIDER_ID) {
    return response;
  }
  return {
    ...response,
    models: response.models.map((model) => ({
      ...model,
      sessionOptions: [
        {
          type: "boolean",
          id: "daybreak",
          label: "Daybreak",
          value: false,
          fixed: model.isDefault,
        },
      ],
    })),
  };
}

function claudeExecutionOptionsResponse(): SystemExecutionOptionsResponse {
  return {
    providers: [
      makeProviderInfo({
        id: "claude-code",
        displayName: "Claude Code",
        logoUrl: null,
        maintenance: { health: true, usage: true, installation: false },
        composerActions: [],
        capabilities: {
          supportsThreadArchive: true,
          supportsThreadRename: true,
          supportsServiceTier: true,
          supportsNativeUserQuestion: true,
          supportsFork: true,
          supportsSessionRewind: true,
          modelCatalogScope: "workspace",
          permissionModes: ["accept-edits", "auto", "full"],
        },
      }),
    ],
    models: [
      {
        id: "claude-opus-4-8[1m]",
        model: "claude-opus-4-8[1m]",
        displayName: "Opus 4.8 (1M)",
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: "high",
        isDefault: true,
      },
      {
        id: "claude-sonnet-5",
        model: "claude-sonnet-5",
        displayName: "Sonnet 5",
        description: "",
        reasoningDiscovery: "known" as const,
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: false,
      },
    ],
    selectedOnlyModels: [],
    permissionCeiling: "full",
    modelLoadError: null,
  };
}

function claudeThreadCreationArgs(resetKey: string, initialModel: string) {
  return {
    scope: "component-local" as const,
    resetKey,
    initialProviderId: "claude-code",
    initialModel,
    initialReasoningLevel: "high" as const,
    initialPermissionMode: "full" as const,
  };
}

function setProjectScopedValue(baseKey: string, value: string): void {
  window.localStorage.setItem(
    getProjectScopedStorageKey(baseKey, PROJECT_ID),
    value,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  vi.mocked(sdk.system.executionOptions).mockResolvedValue(
    executionOptionsResponse(),
  );
  vi.mocked(sdk.system.providerStates).mockResolvedValue({ providers: [] });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("useThreadCreationOptions", () => {
  it("reports reasoning as loading for an unprobed selection until its actual ladder arrives", async () => {
    const discovery = createDeferredPromise<SystemExecutionOptionsResponse>();
    const catalog = executionOptionsResponse();
    const unknown = {
      ...catalog,
      models: catalog.models.map((model) => ({
        ...model,
        reasoningDiscovery: "unknown" as const,
        supportedReasoningEfforts: [],
      })),
    };
    vi.mocked(sdk.system.executionOptions).mockImplementation((args) =>
      args?.selectedModel === "global-model"
        ? discovery.promise
        : Promise.resolve(unknown),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: "selected-model-discovery",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );
    await waitFor(() =>
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({ selectedModel: "global-model" }),
      ),
    );
    expect(result.current.selectedModel).toBe("global-model");
    expect(result.current.reasoningOptions).toEqual([]);
    expect(result.current.isLoadingReasoning).toBe(true);
    await act(async () => discovery.resolve(catalog));
    await waitFor(() =>
      expect(result.current.reasoningOptions.length).toBeGreaterThan(0),
    );
    expect(result.current.isLoadingReasoning).toBe(false);
    expect(result.current.selectedModel).toBe("global-model");
  });

  it("uses refreshed catalog reasoning after selected-model discovery returned no choices", async () => {
    const catalog = executionOptionsResponse();
    const unknown = {
      ...catalog,
      models: catalog.models.map((model) => ({
        ...model,
        reasoningDiscovery: "unknown" as const,
        supportedReasoningEfforts: [],
      })),
    };
    vi.mocked(sdk.system.executionOptions).mockResolvedValue(unknown);
    const { wrapper, queryClient } = createQueryClientTestHarness();
    const routing = {
      environmentId: null,
      hostId: null,
      providerId: GLOBAL_PROVIDER_ID,
    };
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: "refreshed-model-discovery",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          systemExecutionOptionsQueryKey({
            ...routing,
            selectedModel: "global-model",
          }),
        )?.status,
      ).toBe("success"),
    );
    expect(result.current.reasoningOptions).toEqual([]);
    expect(result.current.isLoadingReasoning).toBe(false);
    await act(async () => {
      queryClient.setQueryData(
        systemExecutionOptionsQueryKey(routing),
        catalog,
      );
    });
    await waitFor(() =>
      expect(result.current.reasoningOptions.length).toBeGreaterThan(0),
    );
    expect(result.current.selectedModel).toBe("global-model");
  });

  it("keeps the selected remembered provider branded while models load", () => {
    window.localStorage.setItem("bb.promptbox.provider", "codex");
    writeCachedProviderList(
      providerListCacheKey({ environmentId: null, hostId: null }),
      rememberedProviders(),
    );
    vi.mocked(sdk.system.executionOptions).mockImplementation(
      () => new Promise(() => undefined),
    );

    const { result } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );

    expect(result.current.isLoadingModels).toBe(true);
    expect(result.current.selectedProviderId).toBe("codex");
    expect(
      result.current.providerOptions.find((option) => option.value === "codex")
        ?.icon,
    ).toBeDefined();
  });

  it("does not switch away from a provider when its failed plugin response arrives", async () => {
    window.localStorage.setItem("bb.promptbox.provider", "codex");
    writeCachedProviderList(
      providerListCacheKey({ environmentId: null, hostId: null }),
      rememberedProviders(),
    );
    let resolveOptions: (
      value: SystemExecutionOptionsResponse,
    ) => void = () => {};
    const optionsPromise = new Promise<SystemExecutionOptionsResponse>(
      (resolve) => {
        resolveOptions = resolve;
      },
    );
    vi.mocked(sdk.system.executionOptions).mockReturnValue(optionsPromise);
    const { result } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    act(() => {
      result.current.setSelectedProviderId("codex");
    });
    expect(result.current.selectedProviderId).toBe("codex");

    const base = executionOptionsResponse();
    const templateProvider = base.providers[0];
    if (templateProvider === undefined) {
      throw new Error("execution-options fixture has no provider");
    }
    act(() => {
      resolveOptions({
        ...base,
        providers: [
          {
            ...templateProvider,
            id: "codex",
            pluginId: "provider-codex",
            displayName: "Codex",
            available: false,
          },
          ...base.providers,
        ],
        models: [],
        modelLoadError: {
          providerId: "codex",
          code: "provider_unavailable",
          detail: null,
        },
      });
    });

    await waitFor(() => {
      expect(result.current.selectedProviderId).toBe("codex");
      expect(result.current.modelLoadError).toEqual({
        providerId: "codex",
        code: "provider_unavailable",
        detail: null,
      });
      expect(
        result.current.providerOptions.map((option) => option.value),
      ).toContain("codex");
    });
  });

  it("uses the medium product default for providers without reasoning history", async () => {
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { result } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("project-default");
      expect(result.current.reasoningLevel).toBe("medium");
    });
  });

  it("persists the reconciled reasoning level when switching to a shorter model ladder", async () => {
    const response = executionOptionsResponse();
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      ...response,
      models: [
        {
          id: "wide-model",
          model: "wide-model",
          displayName: "Wide Model",
          description: "",
          reasoningDiscovery: "known" as const,
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
            { reasoningEffort: "xhigh", description: "" },
            { reasoningEffort: "max", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: true,
        },
        {
          id: "short-model",
          model: "short-model",
          displayName: "Short Model",
          description: "",
          reasoningDiscovery: "known" as const,
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: false,
        },
      ],
    });
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "wide-model",
          initialReasoningLevel: "max",
        }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("wide-model");
      expect(result.current.reasoningLevel).toBe("max");
    });

    act(() => {
      result.current.setSelectedModel("short-model");
    });

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("short-model");
      expect(result.current.reasoningLevel).toBe("high");
      expect(result.current.executionInputSources.reasoningLevel).toBe(
        "client-preference",
      );
    });

    act(() => {
      result.current.setSelectedModel("wide-model");
    });

    await waitFor(() => {
      expect(result.current.reasoningLevel).toBe("high");
    });
  });

  it("applies a fork provider, model, and reasoning seed atomically", async () => {
    window.localStorage.setItem("bb.promptbox.provider", GLOBAL_PROVIDER_ID);
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { result } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
    });
    act(() => {
      result.current.setSelectedModel("global-remembered");
      result.current.setReasoningLevel("medium");
    });
    act(() => {
      result.current.setProviderModelReasoning({
        providerId: PROJECT_PROVIDER_ID,
        model: "project-remembered",
        reasoningLevel: "high",
      });
    });

    await waitFor(() => {
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID);
      expect(result.current.selectedModel).toBe("project-remembered");
      expect(result.current.reasoningLevel).toBe("high");
    });

    act(() => {
      result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-remembered");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("project-remembered");
      expect(result.current.reasoningLevel).toBe("high");
    });
  });

  it("restores each provider's model and reasoning selection", async () => {
    window.localStorage.setItem("bb.promptbox.provider", GLOBAL_PROVIDER_ID);
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result, unmount } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    act(() => {
      result.current.setSelectedModel("global-remembered");
      result.current.setReasoningLevel("medium");
    });
    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });

    await waitFor(() => {
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID);
      expect(result.current.selectedModel).toBe("project-default");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    act(() => {
      result.current.setSelectedModel("project-remembered");
      result.current.setReasoningLevel("medium");
    });
    act(() => {
      result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID);
    });

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-remembered");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("project-remembered");
      expect(result.current.reasoningLevel).toBe("medium");
    });

    unmount();
    const reloaded = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    await waitFor(() => {
      expect(reloaded.result.current.selectedProviderId).toBe(
        PROJECT_PROVIDER_ID,
      );
      expect(reloaded.result.current.selectedModel).toBe("project-remembered");
      expect(reloaded.result.current.reasoningLevel).toBe("medium");
    });
    act(() => {
      reloaded.result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(reloaded.result.current.selectedModel).toBe("global-remembered");
      expect(reloaded.result.current.reasoningLevel).toBe("medium");
    });
  });

  it("remembers agent options per provider and moves off a model they rule out", async () => {
    window.localStorage.setItem("bb.promptbox.provider", GLOBAL_PROVIDER_ID);
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      daybreakExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result, unmount } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
      expect(
        result.current.declaredSessionOptions.map((option) => option.id),
      ).toEqual(["daybreak"]);
    });
    expect(result.current.sessionOptionSelections).toEqual({});
    expect(result.current.executionInputSources.model).toBeUndefined();

    act(() => {
      result.current.setSessionOption("daybreak", true);
    });
    await waitFor(() => {
      expect(result.current.sessionOptionSelections).toEqual({
        daybreak: true,
      });
      expect(result.current.selectedModel).toBe("global-remembered");
    });
    expect(result.current.executionInputSources.model).toBe("explicit");
    expect(
      result.current.modelOptions.map((option) => option.disabled === true),
    ).toEqual([true, false]);

    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("project-default");
      expect(result.current.declaredSessionOptions).toEqual([]);
      expect(result.current.sessionOptionSelections).toEqual({});
    });

    unmount();
    const reloaded = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    act(() => {
      reloaded.result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID);
    });
    await waitFor(() => {
      expect(reloaded.result.current.sessionOptionSelections).toEqual({
        daybreak: true,
      });
      expect(reloaded.result.current.selectedModel).toBe("global-remembered");
    });
  });

  it("uses the thread's own option values in a component-local composer instead of remembered ones", async () => {
    window.localStorage.setItem(
      `bb.promptbox.session-options-${GLOBAL_PROVIDER_ID}-1`,
      JSON.stringify({ daybreak: true }),
    );
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      daybreakExecutionOptionsResponse(args?.providerId),
    );
    const threadSelections = { daybreak: false };
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          initialProviderId: GLOBAL_PROVIDER_ID,
          sessionOptionSelections: threadSelections,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
      expect(result.current.sessionOptionSelections).toEqual({
        daybreak: false,
      });
    });
    expect(
      result.current.modelOptions.map((option) => option.disabled === true),
    ).toEqual([false, false]);
  });

  it("refreshes untouched Fast defaults but preserves an unsent choice until thread reset", async () => {
    const { wrapper } = createQueryClientTestHarness();
    const { result, rerender } = renderHook(
      ({ tier, threadId }: { tier: "fast" | "default"; threadId: string }) =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: threadId,
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialServiceTier: tier,
        }),
      { wrapper, initialProps: { tier: "fast", threadId: "thr_one" } },
    );
    await waitFor(() => expect(result.current.serviceTier).toBe("fast"));
    rerender({ tier: "default", threadId: "thr_one" });
    expect(result.current.serviceTier).toBe("default");
    act(() => result.current.setServiceTier("fast"));
    rerender({ tier: "fast", threadId: "thr_one" });
    rerender({ tier: "default", threadId: "thr_one" });
    expect(result.current.serviceTier).toBe("fast");
    rerender({ tier: "default", threadId: "thr_two" });
    expect(result.current.serviceTier).toBe("default");
  });

  it("remembers the new-thread service tier per provider", async () => {
    window.localStorage.setItem("bb.promptbox.provider", GLOBAL_PROVIDER_ID);
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result, unmount } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
      expect(result.current.supportsServiceTier).toBe(true);
    });

    act(() => result.current.setServiceTier("fast"));
    expect(result.current.serviceTier).toBe("fast");
    act(() => {
      result.current.setProviderModelReasoning({
        providerId: PROJECT_PROVIDER_ID,
        model: "project-default",
        reasoningLevel: "high",
      });
    });
    await waitFor(() => {
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID);
      expect(result.current.selectedModel).toBe("project-default");
    });
    expect(result.current.serviceTier).toBeUndefined();
    expect(result.current.executionInputSources.serviceTier).toBeUndefined();

    act(() => result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID));
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID),
    );
    expect(result.current.serviceTier).toBe("fast");

    unmount();
    const reloaded = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    await waitFor(() =>
      expect(reloaded.result.current.serviceTier).toBe("fast"),
    );
    act(() =>
      reloaded.result.current.setSelectedProviderId(PROJECT_PROVIDER_ID),
    );
    await waitFor(() =>
      expect(reloaded.result.current.selectedProviderId).toBe(
        PROJECT_PROVIDER_ID,
      ),
    );
    expect(reloaded.result.current.serviceTier).toBeUndefined();
  });

  it("applies the initial service tier only to the initial provider", async () => {
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialServiceTier: "fast",
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.serviceTier).toBe("fast"));

    act(() => result.current.setSelectedProviderId(PROJECT_PROVIDER_ID));
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID),
    );
    expect(result.current.serviceTier).toBeUndefined();
    expect(result.current.executionInputSources.serviceTier).toBeUndefined();
  });

  it("remembers the component-local service tier per provider", async () => {
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          initialProviderId: GLOBAL_PROVIDER_ID,
        }),
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.selectedModel).toBe("global-default"),
    );

    act(() => result.current.setServiceTier("fast"));
    act(() => result.current.setSelectedProviderId(PROJECT_PROVIDER_ID));
    await waitFor(() =>
      expect(result.current.selectedModel).toBe("project-default"),
    );
    expect(result.current.serviceTier).toBeUndefined();
    expect(result.current.executionInputSources.serviceTier).toBeUndefined();

    act(() => {
      result.current.setProviderModelReasoning({
        providerId: GLOBAL_PROVIDER_ID,
        model: "global-default",
        reasoningLevel: "low",
      });
    });
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID),
    );
    expect(result.current.serviceTier).toBe("fast");
  });

  it("offers each model's own tiers and keeps the chosen tier for the models that have it", async () => {
    const base = executionOptionsResponse();
    const [tiered, untiered] = base.models;
    if (tiered === undefined || untiered === undefined) {
      throw new Error("execution-options fixture needs two models");
    }
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      ...base,
      providers: base.providers.map((provider) => ({
        ...provider,
        serviceTiers: [
          { id: "default", label: "Default" },
          { id: "fast", label: "Fast" },
          { id: "ultrafast", label: "Ultrafast" },
        ],
      })),
      models: [
        {
          ...tiered,
          supportedServiceTiers: [
            { id: "fast", description: "1.5x speed" },
            { id: "ultrafast" },
          ],
        },
        { ...untiered, supportedServiceTiers: [] },
      ],
    });
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: tiered.model,
          initialServiceTier: "ultrafast",
        }),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current.serviceTierOptions).toEqual([
        { id: "fast", label: "Fast", description: "1.5x speed" },
        { id: "ultrafast", label: "Ultrafast" },
      ]),
    );
    expect(result.current.serviceTier).toBe("ultrafast");

    act(() => result.current.setSelectedModel(untiered.model));
    await waitFor(() => expect(result.current.serviceTierOptions).toEqual([]));
    expect(result.current.supportsServiceTier).toBe(true);
    expect(result.current.serviceTier).toBe("default");

    act(() => result.current.setSelectedModel(tiered.model));
    await waitFor(() => expect(result.current.serviceTier).toBe("ultrafast"));
  });

  it("hides fast mode and resolves a saved fast choice to default while disallowed", async () => {
    const { wrapper, queryClient } = createQueryClientTestHarness();
    queryClient.setQueryData(systemConfigQueryKey(), {
      generalSettings: { allowFastServiceTier: false },
    });
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialServiceTier: "fast",
        }),
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID),
    );
    expect(result.current.supportsServiceTier).toBe(false);
    expect(result.current.serviceTier).toBe("default");
    expect(
      result.current.serviceTierSupportByProvider[GLOBAL_PROVIDER_ID],
    ).toBe(false);
  });

  it("keeps provider selections local in component-local composers", async () => {
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          initialProviderId: GLOBAL_PROVIDER_ID,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-default");
    });
    act(() => {
      result.current.setSelectedModel("global-remembered");
      result.current.setReasoningLevel("medium");
    });
    act(() => {
      result.current.setSelectedProviderId(PROJECT_PROVIDER_ID);
    });

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("project-default");
      expect(result.current.reasoningLevel).toBe("medium");
    });
    act(() => {
      result.current.setSelectedModel("project-remembered");
      result.current.setReasoningLevel("medium");
    });
    act(() => {
      result.current.setSelectedProviderId(GLOBAL_PROVIDER_ID);
    });

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-remembered");
      expect(result.current.reasoningLevel).toBe("medium");
    });
  });

  it("routes root-composer provider discovery through the selected project host", async () => {
    window.localStorage.setItem("bb.promptbox.provider", GLOBAL_PROVIDER_ID);
    window.localStorage.setItem(
      `bb.promptbox.model-${GLOBAL_PROVIDER_ID}-1`,
      "global-model",
    );
    window.localStorage.setItem(
      `bb.promptbox.service-tier-${GLOBAL_PROVIDER_ID}-1`,
      "default",
    );
    window.localStorage.setItem(
      `bb.promptbox.reasoning-${GLOBAL_PROVIDER_ID}-1`,
      "high",
    );
    window.localStorage.setItem(
      "bb.promptbox.permission-mode",
      "workspace-write",
    );
    window.localStorage.setItem(
      "bb.promptbox.environment",
      "host:global-host:worktree",
    );

    setProjectScopedValue("bb.promptbox.provider", PROJECT_PROVIDER_ID);
    setProjectScopedValue("bb.promptbox.model", "project-model");
    setProjectScopedValue("bb.promptbox.service-tier", "fast");
    setProjectScopedValue("bb.promptbox.reasoning", "low");
    setProjectScopedValue("bb.promptbox.permission-mode", "readonly");
    setProjectScopedValue(
      "bb.promptbox.environment",
      "host:project-host:local",
    );

    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
          resolveProviderRouting: (value) => ({
            query:
              value === "provider:project-checkout"
                ? { hostId: "project-host" }
                : {},
            newMachine: false,
          }),
          initialProviderId: "initial-provider",
          initialModel: "initial-model",
          initialServiceTier: "fast",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
          initialEnvironmentSelectionValue: "provider:git-worktree",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: undefined,
          hostId: "project-host",
          providerId: GLOBAL_PROVIDER_ID,
        }),
      );
      expect(sdk.system.executionOptions).not.toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: undefined,
          hostId: "project-host",
          providerId: PROJECT_PROVIDER_ID,
        }),
      );
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID);
      expect(result.current.selectedProviderComposerActions).toEqual([
        { kind: "skills", trigger: "/" },
        {
          kind: "plan",
          command: { trigger: "/", name: "plan", trailingText: " " },
        },
      ]);
      expect(result.current.selectedModel).toBe("global-model");
      expect(result.current.serviceTier).toBe("default");
      expect(result.current.reasoningLevel).toBe("high");
      expect(result.current.permissionMode).toBe("accept-edits");
      expect(result.current.environmentSelectionValue).toBe(
        "provider:project-checkout",
      );
      expect(result.current.executionOptionsRouting).toEqual({
        hostId: "project-host",
      });
    });
  });

  it("disables permission modes above the machine's permission limit", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      ...executionOptionsResponse(),
      permissionCeiling: "auto",
    });
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialPermissionMode: "full",
          initialEnvironmentSelectionValue: "host:capped-host:local",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(
        result.current.permissionModeOptions.map((option) => [
          option.value,
          option.disabled ?? false,
        ]),
      ).toEqual([
        ["accept-edits", false],
        ["auto", false],
        ["full", true],
      ]);
      expect(result.current.permissionMode).toBe("auto");
    });
    expect(
      result.current.permissionModeOptions.find(
        (option) => option.value === "full",
      )?.disabledReason,
    ).toContain("permission limit");
  });

  it("uses the cached machine limit before the routed answer lands", async () => {
    let resolveExecutionOptions: (
      value: SystemExecutionOptionsResponse,
    ) => void;
    vi.mocked(sdk.system.executionOptions).mockReturnValue(
      new Promise<SystemExecutionOptionsResponse>((resolve) => {
        resolveExecutionOptions = resolve;
      }),
    );
    const { wrapper, queryClient } = createQueryClientTestHarness();
    queryClient.setQueryData(hostsQueryKey(), [
      {
        id: "capped-host",
        name: "capped",
        type: "persistent",
        status: "connected",
        maxPermissionMode: "accept-edits",
        lastSeenAt: null,
        lastRejectedProtocolVersion: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ]);

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialPermissionMode: "full",
          initialEnvironmentSelectionValue: "host:capped-host:local",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(
        result.current.permissionModeOptions.find(
          (option) => option.value === "full",
        )?.disabled,
      ).toBe(true);
    });
    resolveExecutionOptions!(executionOptionsResponse());
  });

  it("ignores the primary host permission ceiling when routing targets a new machine", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      ...executionOptionsResponse(),
      permissionCeiling: "accept-edits",
    });
    setProjectScopedValue("bb.promptbox.environment", "provider:cloud-sandbox");
    const { wrapper, queryClient } = createQueryClientTestHarness();
    queryClient.setQueryData(hostsQueryKey(), [
      {
        id: "primary-host",
        name: "primary",
        type: "persistent",
        status: "connected",
        maxPermissionMode: "accept-edits",
        lastSeenAt: null,
        lastRejectedProtocolVersion: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ]);

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialPermissionMode: "full",
          resolveProviderRouting: (value) => ({
            query: {},
            newMachine: value === "provider:cloud-sandbox",
          }),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.permissionModeIsVerified).toBe(true);
    });
    expect(
      result.current.permissionModeOptions.map((option) => [
        option.value,
        option.disabled ?? false,
      ]),
    ).toEqual([
      ["accept-edits", false],
      ["auto", false],
      ["full", false],
    ]);
    expect(result.current.permissionMode).toBe("full");
  });

  it("persists new-thread environment selection under the project key", () => {
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
        }),
      { wrapper },
    );

    act(() => {
      result.current.setEnvironmentSelectionValue("host:project-host:worktree");
    });

    expect(window.localStorage.getItem("bb.promptbox.environment")).toBeNull();
    expect(
      window.localStorage.getItem(
        getProjectScopedStorageKey("bb.promptbox.environment", PROJECT_ID),
      ),
    ).toBe("host:project-host:worktree");
  });

  it("migrates a stored legacy worktree selection to the worktree provider", () => {
    const { wrapper } = createQueryClientTestHarness();
    window.localStorage.setItem(
      getProjectScopedStorageKey("bb.promptbox.environment", PROJECT_ID),
      "host:project-host:worktree",
    );

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
        }),
      { wrapper },
    );

    expect(result.current.environmentSelectionValue).toBe(
      "provider:git-worktree",
    );
  });

  it("routes a host-scoped component-local catalog by the environment's host", async () => {
    const { queryClient, wrapper } = createQueryClientTestHarness();
    seedDeclaredCatalogScope(queryClient, "claude-code", "host");

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          environmentId: "env_follow_up",
          environmentHostId: "host_follow_up",
          resetKey: "thr_host_scoped",
          initialProviderId: "claude-code",
          initialModel: "claude-opus-5",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: undefined,
          hostId: "host_follow_up",
          providerId: "claude-code",
        }),
      );
      expect(result.current.executionOptionsRouting).toEqual({
        hostId: "host_follow_up",
      });
    });
  });

  it("keeps a loaded catalog visible when its first roster reveals host scope", async () => {
    const hostScoped = executionOptionsResponse();
    const [provider] = hostScoped.providers;
    if (provider === undefined) throw new Error("fixture has no provider");
    provider.capabilities = {
      ...provider.capabilities,
      modelCatalogScope: "host",
    };
    vi.mocked(sdk.system.executionOptions).mockImplementation((args) =>
      args?.hostId ? new Promise(() => {}) : Promise.resolve(hostScoped),
    );

    const { wrapper } = createQueryClientTestHarness();
    const { result, rerender } = renderHook(
      ({ environmentId }) =>
        useThreadCreationOptions({
          scope: "component-local",
          environmentId,
          environmentHostId: "host_follow_up",
          resetKey: "thr_cold_cache",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "model-a",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
        }),
      { wrapper, initialProps: { environmentId: "env_follow_up" } },
    );

    await waitFor(() => {
      expect(result.current.modelOptions).toHaveLength(2);
    });
    expect(result.current.isLoadingModels).toBe(false);
    expect(
      result.current.reasoningOptions.map((option) => option.value),
    ).toEqual(["medium", "high"]);
    expect(result.current.executionOptionsRouting).toEqual({
      environmentId: "env_follow_up",
    });
    expect(sdk.system.executionOptions).toHaveBeenCalledTimes(1);

    rerender({ environmentId: "env_changed" });
    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: undefined,
          hostId: "host_follow_up",
          providerId: GLOBAL_PROVIDER_ID,
        }),
      );
    });
  });

  it("names a new thread's project only for a provider that reads its catalog from the workspace", async () => {
    const requestedProjectIds = async (
      modelCatalogScope: ProviderModelCatalogScope,
      routing: { environmentId: string } | { hostId: string },
    ): Promise<unknown[]> => {
      vi.mocked(sdk.system.executionOptions).mockClear();
      const { queryClient, wrapper } = createQueryClientTestHarness();
      seedDeclaredCatalogScope(queryClient, "pi", modelCatalogScope);
      const { unmount } = renderHook(
        () =>
          useThreadCreationOptions({
            scope: "new-thread",
            preferenceProjectId: PROJECT_ID,
            catalogProjectId: PROJECT_ID,
            resolveProviderRouting: () => ({
              query: routing,
              newMachine: false,
            }),
            initialProviderId: "pi",
            initialModel: "anthropic/opus",
            initialReasoningLevel: "medium",
            initialPermissionMode: "full",
          }),
        { wrapper },
      );
      await waitFor(() => {
        expect(sdk.system.executionOptions).toHaveBeenCalledWith(
          expect.objectContaining({ ...routing, providerId: "pi" }),
        );
      });
      unmount();
      return [
        ...new Set(
          vi
            .mocked(sdk.system.executionOptions)
            .mock.calls.map(([args]) => args?.projectId),
        ),
      ];
    };

    expect(
      await requestedProjectIds("workspace", { hostId: "project-host" }),
    ).toEqual([PROJECT_ID]);
    expect(
      await requestedProjectIds("host", { hostId: "project-host" }),
    ).toEqual([undefined]);
    expect(
      await requestedProjectIds("workspace", { environmentId: "env_reuse" }),
    ).toEqual([undefined]);
  });

  it("keeps a workspace-scoped component-local catalog routed by environment", async () => {
    const { queryClient, wrapper } = createQueryClientTestHarness();
    seedDeclaredCatalogScope(queryClient, "pi", "workspace");

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          environmentId: "env_follow_up",
          environmentHostId: "host_follow_up",
          resetKey: "thr_workspace_scoped",
          initialProviderId: "pi",
          initialModel: "anthropic/opus",
          initialReasoningLevel: "medium",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: "env_follow_up",
          hostId: undefined,
          providerId: "pi",
        }),
      );
      expect(result.current.executionOptionsRouting).toEqual({
        environmentId: "env_follow_up",
      });
    });
  });

  it("loads provider composer actions for environmentless component-local threads", async () => {
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          environmentId: undefined,
          resetKey: "thr_environmentless",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "global-model",
          initialServiceTier: "default",
          initialReasoningLevel: "medium",
          initialPermissionMode: "accept-edits",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: undefined,
          providerId: GLOBAL_PROVIDER_ID,
        }),
      );
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID);
      expect(result.current.selectedProviderComposerActions).toEqual([
        { kind: "skills", trigger: "/" },
        {
          kind: "plan",
          command: { trigger: "/", name: "plan", trailingText: " " },
        },
      ]);
    });
  });

  it("marks a definitive missing component-local model fallback as explicit", async () => {
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: "thr_stale_model",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "claude-mythos-5",
          initialReasoningLevel: "high",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-model");
      expect(result.current.executionInputSources.model).toBe("explicit");
    });
  });

  it("overrides a stale project model default when creating a new thread", async () => {
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferenceProjectId: PROJECT_ID,
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "removed-project-default",
          initialReasoningLevel: "high",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("global-model");
      expect(result.current.executionInputSources.model).toBe("explicit");
    });
  });

  it("keeps an existing model when provider discovery fails temporarily", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValueOnce({
      ...executionOptionsResponse(),
      modelLoadError: {
        providerId: GLOBAL_PROVIDER_ID,
        code: "failed",
        detail: null,
      },
    });
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: "thr_model_discovery_failure",
          initialProviderId: GLOBAL_PROVIDER_ID,
          initialModel: "still-valid-model",
          initialReasoningLevel: "high",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.modelLoadFailed).toBe(true);
      expect(result.current.selectedModel).toBe("still-valid-model");
      expect(result.current.executionInputSources.model).toBeUndefined();
    });
  });

  it("keeps a stored model through a cold-cache probe and recovers only once it lands", async () => {
    let resolveOptions: (
      value: SystemExecutionOptionsResponse,
    ) => void = () => {};
    vi.mocked(sdk.system.executionOptions).mockReturnValueOnce(
      new Promise<SystemExecutionOptionsResponse>((resolve) => {
        resolveOptions = resolve;
      }),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: "thr_claude_preload",
          initialProviderId: "claude-code",
          initialModel: "claude-mythos-5",
          initialReasoningLevel: "high",
          initialPermissionMode: "full",
        }),
      { wrapper },
    );

    expect(result.current.modelOptions).toEqual([]);
    expect(result.current.selectedModel).toBe("claude-mythos-5");
    expect(result.current.executionInputSources.model).toBeUndefined();

    act(() => {
      resolveOptions(claudeExecutionOptionsResponse());
    });

    await waitFor(() => {
      expect(result.current.selectedModel).toBe("claude-opus-4-8[1m]");
      expect(result.current.executionInputSources.model).toBe("explicit");
    });
  });

  it("preloads the account's real model ids so a preload-window pick survives", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue(
      claudeExecutionOptionsResponse(),
    );

    const first = renderHook(
      () =>
        useThreadCreationOptions(
          claudeThreadCreationArgs("thr_cached_first", "claude-opus-4-8[1m]"),
        ),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    await waitFor(() => {
      expect(
        first.result.current.modelOptions.map((option) => option.value),
      ).toEqual(["claude-opus-4-8[1m]", "claude-sonnet-5"]);
    });
    first.unmount();

    let resolveOptions: (
      value: SystemExecutionOptionsResponse,
    ) => void = () => {};
    vi.mocked(sdk.system.executionOptions).mockReturnValueOnce(
      new Promise<SystemExecutionOptionsResponse>((resolve) => {
        resolveOptions = resolve;
      }),
    );
    const second = renderHook(
      () =>
        useThreadCreationOptions(
          claudeThreadCreationArgs("thr_cached_second", "claude-sonnet-5"),
        ),
      { wrapper: createQueryClientTestHarness().wrapper },
    );

    await waitFor(() => {
      expect(
        second.result.current.modelOptions.map((option) => option.value),
      ).toEqual(["claude-opus-4-8[1m]", "claude-sonnet-5"]);
    });
    expect(second.result.current.selectedModel).toBe("claude-sonnet-5");

    act(() => {
      resolveOptions(claudeExecutionOptionsResponse());
    });

    await waitFor(() => {
      expect(second.result.current.selectedModel).toBe("claude-sonnet-5");
      expect(second.result.current.executionInputSources.model).toBeUndefined();
    });
  });

  it("latches the initial ready provider instead of resolving it again after a machine switch", async () => {
    window.localStorage.setItem(
      "bb.promptbox.environment",
      "provider:project-checkout",
    );
    vi.mocked(sdk.system.providerStates).mockImplementation(async (args) =>
      args?.hostId === "remote-host"
        ? readyProviderStates(PROJECT_PROVIDER_ID)
        : readyProviderStates(GLOBAL_PROVIDER_ID),
    );
    const { wrapper } = createQueryClientTestHarness();
    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          preferReadyProviderWhenUnset: true,
          resolveProviderRouting: (value) => ({
            query:
              value === "provider:project-checkout"
                ? { hostId: "remote-host" }
                : value === "provider:git-worktree"
                  ? { hostId: "second-host" }
                  : {},
            newMachine: false,
          }),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.providerStates).toHaveBeenCalledWith({
        environmentId: undefined,
        hostId: "remote-host",
        signal: expect.any(AbortSignal),
      });
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID);
      expect(result.current.executionInputSources).toMatchObject({
        providerId: "client-preference",
      });
      expect(result.current.executionInputSources.model).toBeUndefined();
    });
    const initialDiscoveryCallCount = vi.mocked(sdk.system.providerStates).mock
      .calls.length;

    act(() => {
      result.current.setEnvironmentSelectionValue("provider:git-worktree");
    });

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: "second-host",
          providerId: PROJECT_PROVIDER_ID,
        }),
      );
      expect(result.current.selectedProviderId).toBe(PROJECT_PROVIDER_ID);
    });
    expect(sdk.system.providerStates).toHaveBeenCalledTimes(
      initialDiscoveryCallCount,
    );
    expect(sdk.system.providerStates).not.toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "second-host" }),
    );
  });

  it("loads the fallback provider's catalog when the stored provider is no longer offered", async () => {
    window.localStorage.setItem("bb.promptbox.provider", "removed-provider");
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      args?.providerId === "removed-provider"
        ? {
            ...executionOptionsResponse(),
            models: [],
            selectedOnlyModels: [],
          }
        : providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () => useThreadCreationOptions({ scope: "new-thread" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: GLOBAL_PROVIDER_ID }),
      );
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID);
      expect(result.current.modelOptions.map((option) => option.value)).toEqual(
        ["global-default", "global-remembered"],
      );
    });
    expect(window.localStorage.getItem("bb.promptbox.provider")).toContain(
      "removed-provider",
    );
    expect(
      readCachedModelCatalog(
        modelCatalogCacheKey({
          environmentId: null,
          hostId: null,
          providerId: "removed-provider",
        }),
      ),
    ).toBeNull();
  });

  it("sends the fallback provider it shows when the stored provider is no longer offered", async () => {
    window.localStorage.setItem("bb.promptbox.provider", "removed-provider");
    window.localStorage.setItem(
      `bb.promptbox.model-${GLOBAL_PROVIDER_ID}-1`,
      "global-remembered",
    );
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) =>
      args?.providerId === "removed-provider"
        ? {
            ...executionOptionsResponse(),
            models: [],
            selectedOnlyModels: [],
          }
        : providerExecutionOptionsResponse(args?.providerId),
    );
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
          initialProviderId: PROJECT_PROVIDER_ID,
          initialModel: "project-remembered",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProviderId).toBe(GLOBAL_PROVIDER_ID);
      expect(result.current.selectedModel).toBe("global-remembered");
      expect(result.current.executionInputSources).toMatchObject({
        providerId: "client-preference",
        model: "client-preference",
      });
    });
  });

  it("routes reusable root-composer worktrees through their environment", async () => {
    const { wrapper } = createQueryClientTestHarness();

    const { result } = renderHook(
      () =>
        useThreadCreationOptions({
          scope: "new-thread",
        }),
      { wrapper },
    );

    act(() => {
      result.current.setEnvironmentSelectionValue("reuse:env-remote");
    });

    await waitFor(() => {
      expect(sdk.system.executionOptions).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: "env-remote",
          hostId: undefined,
          providerId: undefined,
        }),
      );
      expect(result.current.executionOptionsRouting).toEqual({
        environmentId: "env-remote",
      });
    });
  });
});

describe("provider picker variants", () => {
  const host = makeProviderInfo({ id: "devin", displayName: "Devin" });
  const cloud = makeProviderInfo({
    id: "devin-cloud",
    displayName: "Devin",
    placement: "server",
    pickerParentId: "devin",
  });
  const other = makeProviderInfo({ id: "codex" });
  const options = {
    ...executionOptionsResponse(),
    providers: [host, other, cloud],
  };
  const resolveProviderRouting = () => ({
    query: { hostId: "host_1" },
    newMachine: false,
  });

  beforeEach(() => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue(options);
  });

  it("keeps Cloud local to one draft across a project change and leaves another pane's pick alone after send", async () => {
    const { result, rerender } = renderHook(
      (project: string) => ({
        left: useThreadCreationOptions({
          initialProviderId: "devin",
          resetKey: project,
          providerDraftKey: "left",
          resolveProviderRouting,
        }),
        right: useThreadCreationOptions({
          initialProviderId: "devin",
          resolveProviderRouting,
        }),
      }),
      { wrapper: createQueryClientTestHarness().wrapper, initialProps: "a" },
    );
    await waitFor(() =>
      expect(result.current.left.selectedProviderId).toBe("devin"),
    );
    expect(result.current.right.providerOptions.map((p) => p.value)).toEqual([
      "devin",
      "codex",
    ]);
    act(() => result.current.left.setSelectedProviderId("devin-cloud"));
    await waitFor(() =>
      expect(result.current.left.modelCatalogIsVerified).toBe(true),
    );
    expect(result.current.left.providerOptions.map((p) => p.value)).toEqual([
      "devin-cloud",
      "codex",
    ]);
    expect(result.current.left.executionOptionsRouting).toEqual({});
    expect(result.current.left.executionInputSources.providerId).toBe(
      "explicit",
    );
    expect(result.current.right.selectedProviderId).toBe("devin");
    expect(result.current.right.executionOptionsRouting).toEqual({
      hostId: "host_1",
    });
    expect(localStorage.getItem("bb.promptbox.provider")).toBeFalsy();
    rerender("b");
    expect(result.current.left.selectedProviderId).toBe("devin-cloud");
    act(() => result.current.right.setSelectedProviderId("codex"));
    await waitFor(() =>
      expect(result.current.right.selectedProviderId).toBe("codex"),
    );
    expect(result.current.left.selectedProviderId).toBe("devin-cloud");
    act(() => result.current.left.setSelectedProviderId("devin"));
    expect(result.current.left.selectedProviderId).toBe("devin");
    expect(result.current.right.selectedProviderId).toBe("codex");
    act(() => result.current.left.resetProviderVariant());
    expect(result.current.left.selectedProviderId).toBe("devin");
    act(() => result.current.left.setSelectedProviderId("devin-cloud"));
    expect(result.current.left.selectedProviderId).toBe("devin-cloud");
    act(() => result.current.left.resetProviderVariant());
    expect(result.current.left.selectedProviderId).toBe("codex");
    expect(result.current.right.selectedProviderId).toBe("codex");
    expect(localStorage.getItem("bb.promptbox.provider")).toBe("codex");
  });

  it.each(["not installed", "unavailable"])(
    "offers Cloud for an explicit pick if the local agent is %s",
    async (kind) => {
      const local =
        kind === "not installed" ? [] : [{ ...host, available: false }];
      vi.mocked(sdk.system.executionOptions).mockResolvedValue({
        ...options,
        providers: [other, ...local, cloud],
      });
      const { result } = renderHook(
        () =>
          useThreadCreationOptions({
            initialProviderId: "codex",
            resolveProviderRouting,
          }),
        { wrapper: createQueryClientTestHarness().wrapper },
      );
      await waitFor(() =>
        expect(result.current.providerOptions.map((p) => p.value)).toEqual([
          "codex",
          "devin-cloud",
        ]),
      );
      expect(result.current.selectedProviderId).toBe("codex");
      act(() => result.current.setSelectedProviderId("devin-cloud"));
      await waitFor(() =>
        expect(result.current.selectedProviderId).toBe("devin-cloud"),
      );
      expect(result.current.executionOptionsRouting).toEqual({});
      act(() => result.current.resetProviderVariant());
      expect(result.current.selectedProviderId).toBe("codex");
    },
  );
  it("resumes following the shared preference when toggled back to the current default", async () => {
    const { result } = renderHook(
      () => ({
        left: useThreadCreationOptions({ initialProviderId: "devin" }),
        right: useThreadCreationOptions({ initialProviderId: "devin" }),
      }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    await waitFor(() =>
      expect(result.current.left.selectedProviderId).toBe("devin"),
    );
    act(() => result.current.left.setSelectedProviderId("devin-cloud"));
    expect(result.current.left.selectedProviderId).toBe("devin-cloud");
    act(() => result.current.left.setSelectedProviderId("devin"));
    expect(result.current.left.selectedProviderId).toBe("devin");
    expect(localStorage.getItem("bb.promptbox.provider")).toBeFalsy();
    act(() => result.current.right.setSelectedProviderId("codex"));
    await waitFor(() =>
      expect(result.current.left.selectedProviderId).toBe("codex"),
    );
  });

  it("counts the group once and never stores a variant from a combined provider/model pick", async () => {
    vi.mocked(sdk.system.executionOptions).mockResolvedValue({
      ...options,
      providers: [host, cloud],
    });
    const { result } = renderHook(
      () => useThreadCreationOptions({ initialProviderId: "devin" }),
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe("devin"),
    );
    expect(result.current.hasMultipleProviders).toBe(false);
    act(() =>
      result.current.setProviderModelReasoning({
        providerId: "devin-cloud",
        model: "project-model",
        reasoningLevel: "medium",
      }),
    );
    await waitFor(() =>
      expect(result.current.modelCatalogIsVerified).toBe(true),
    );
    expect(result.current.selectedProviderId).toBe("devin-cloud");
    expect(result.current.hasMultipleProviders).toBe(false);
    expect(result.current.providerOptions.map((p) => p.value)).toEqual([
      "devin-cloud",
    ]);
    act(() => result.current.resetProviderVariant());
    expect(result.current.selectedProviderId).toBe("devin");
    expect(localStorage.getItem("bb.promptbox.provider")).toBeFalsy();
    expect(sessionStorage.getItem("bb.promptbox.provider")).toBeFalsy();
  });

  it("normalizes a stale saved variant to its parent's own catalog", async () => {
    localStorage.setItem("bb.promptbox.provider", "devin-cloud");
    vi.mocked(sdk.system.executionOptions).mockImplementation(async (args) => ({
      ...providerExecutionOptionsResponse(
        args?.providerId === "devin" ? PROJECT_PROVIDER_ID : GLOBAL_PROVIDER_ID,
      ),
      providers: options.providers,
    }));
    const { result } = renderHook(() => useThreadCreationOptions(), {
      wrapper: createQueryClientTestHarness().wrapper,
    });
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe("devin"),
    );
    await waitFor(() =>
      expect(result.current.selectedModel).toBe("project-default"),
    );
  });

  it.each(["failure", "removed"] as const)(
    "keeps Cloud selected without borrowing the host catalog on %s",
    async (outcome) => {
      vi.mocked(sdk.system.executionOptions)
        .mockResolvedValueOnce(options)
        .mockImplementation(async () => {
          if (outcome === "failure") throw new Error("Disconnected");
          return { ...options, providers: [host, other] };
        });
      const { result } = renderHook(
        () =>
          useThreadCreationOptions({
            initialProviderId: "devin",
            resolveProviderRouting,
          }),
        { wrapper: createQueryClientTestHarness().wrapper },
      );
      await waitFor(() =>
        expect(result.current.selectedProviderId).toBe("devin"),
      );
      act(() => result.current.setSelectedProviderId("devin-cloud"));
      await waitFor(() => expect(result.current.modelLoadFailed).toBe(true));
      expect(result.current.selectedProviderId).toBe("devin-cloud");
      expect(result.current.modelLoadError?.code).toBe("provider_unavailable");
      expect(result.current.modelOptions).toEqual([]);
      expect(result.current.providerOptions.map((p) => p.value)).toContain(
        "devin-cloud",
      );
      act(() => result.current.setSelectedProviderId("devin"));
      await waitFor(() =>
        expect(result.current.selectedProviderId).toBe("devin"),
      );
    },
  );

  it("keeps an existing Cloud thread's id through handoff cancellation, and resets on the next thread", async () => {
    const { result, rerender } = renderHook(
      (id: string) =>
        useThreadCreationOptions({
          scope: "component-local",
          resetKey: id,
          initialProviderId: id,
          initialModel: "global-model",
        }),
      {
        wrapper: createQueryClientTestHarness().wrapper,
        initialProps: "devin-cloud",
      },
    );
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe("devin-cloud"),
    );
    expect(result.current.providerOptions.map((p) => p.value)).toEqual([
      "devin-cloud",
      "codex",
    ]);
    act(() => result.current.setSelectedProviderId("codex"));
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe("codex"),
    );
    act(() =>
      result.current.setProviderModelReasoning({
        providerId: "devin-cloud",
        model: "global-model",
        reasoningLevel: "medium",
      }),
    );
    expect(result.current.selectedProviderId).toBe("devin-cloud");
    rerender("devin");
    await waitFor(() =>
      expect(result.current.selectedProviderId).toBe("devin"),
    );
    expect(result.current.providerOptions.map((p) => p.value)).toEqual([
      "devin",
      "codex",
    ]);
    rerender("codex");
    expect(result.current.selectedProviderId).toBe("codex");
    expect(result.current.providerOptions.map((p) => p.value)).toEqual([
      "devin",
      "codex",
    ]);
  });
});
