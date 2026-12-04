import { describe, expect, it } from "vitest";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import {
  resolveNewThreadBlocker,
  type ResolveNewThreadSubmitDisabledReasonArgs,
} from "./NewThreadComposer";
import {
  findServerPlacedProvider,
  resolveServerPlacedSignInPrompt,
  SERVER_PLACED_THREAD_ENVIRONMENT,
} from "./server-placed-provider";

const hostProvider = makeProviderInfo({ id: "codex", displayName: "Codex" });
const serverProvider = makeProviderInfo({
  id: "some-server-placed",
  pluginId: "some-plugin",
  displayName: "Some agent",
  placement: "server",
  strings: {
    signInHint: "Sign in under Settings, Plugins, Some agent.",
    expiredHint: "Sign in again.",
    installUrl: "https://example.test",
  },
});
const providers = [hostProvider, serverProvider];

const ready = {
  environmentProviderInputsBlocker: null,
  environmentSetupRequiredReason: null,
  isCopyingAttachments: false,
  isLoadingModels: false,
  isSubmitting: false,
  isUploading: false,
  modelLoadError: null,
  projectDefaultsStatus: "resolved",
  projectDefaultsUnavailable: false,
  promptInputEmpty: false,
  providerDisplayName: "Some agent",
  selectedProviderId: "some-server-placed",
  selectedThreadModel: "provider/model",
  submissionEnvironmentUnavailable: false,
} satisfies ResolveNewThreadSubmitDisabledReasonArgs;

describe("a provider that runs in the bb server, in the new-thread composer", () => {
  it("is told apart only by where ProviderInfo says it runs", () => {
    expect(findServerPlacedProvider(providers, "some-server-placed")).toBe(
      serverProvider,
    );
    expect(findServerPlacedProvider(providers, "codex")).toBeNull();
    expect(findServerPlacedProvider(providers, "nobody")).toBeNull();
  });

  it("starts its thread with no environment of the composer's choosing", () => {
    expect(SERVER_PLACED_THREAD_ENVIRONMENT).toEqual({
      type: "project-default",
    });
  });

  it("says where to sign in when it offers no model, with the plugin whose settings to open", () => {
    expect(
      resolveServerPlacedSignInPrompt({
        provider: serverProvider,
        isLoadingModels: false,
        modelLoadFailed: false,
        modelCount: 0,
      }),
    ).toEqual({
      pluginId: "some-plugin",
      title: "Some agent has no model to use yet",
      description: "Sign in under Settings, Plugins, Some agent.",
    });
  });

  it("says nothing while the list is loading, when it failed to load, when there is a model, or for a provider on a machine", () => {
    const empty = {
      provider: serverProvider,
      isLoadingModels: false,
      modelLoadFailed: false,
      modelCount: 0,
    };
    for (const change of [
      { isLoadingModels: true },
      { modelLoadFailed: true },
      { modelCount: 1 },
      { provider: null },
    ]) {
      expect(
        resolveServerPlacedSignInPrompt({ ...empty, ...change }),
      ).toBeNull();
    }
  });

  it("holds the send with the sign-in hint even when a model from an earlier sign-in is still remembered", () => {
    expect(
      resolveNewThreadBlocker({
        ...ready,
        signInRequiredMessage: "Sign in under Settings, Plugins, Some agent.",
      }),
    ).toEqual({
      message: "Sign in under Settings, Plugins, Some agent.",
      reason: "sign_in",
    });
    expect(resolveNewThreadBlocker(ready)).toBeNull();
    expect(
      resolveNewThreadBlocker({ ...ready, signInRequiredMessage: null }),
    ).toBeNull();
  });
});
