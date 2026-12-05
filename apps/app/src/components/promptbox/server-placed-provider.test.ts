import { describe, expect, it } from "vitest";
import {
  resolveNewThreadBlocker,
  type ResolveNewThreadSubmitDisabledReasonArgs,
} from "./NewThreadComposer";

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
