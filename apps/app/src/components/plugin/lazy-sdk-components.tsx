import type { ComponentProps } from "react";
import type {
  BranchPickerProps,
  ExperimentalPermissionModePickerProps,
  ExperimentalProviderModelPickerProps,
  FollowUpComposerProps,
  NewThreadComposerProps,
} from "@get-bb/plugin-sdk";
import type { ImageLightbox } from "@/components/ui/image-lightbox";
import type { VoiceInputTextarea } from "@/components/promptbox/VoiceInputTextarea";
import { sdkMember } from "./sdk-member";

export const LazyPluginNewThreadComposer = sdkMember<NewThreadComposerProps>({
  id: "plugin-sdk-new-thread-composer",
  load: () =>
    import("./PluginNewThreadComposer").then(
      (module) => module.PluginNewThreadComposer,
    ),
});

export const LazyPluginProviderModelPicker =
  sdkMember<ExperimentalProviderModelPickerProps>({
    id: "plugin-sdk-provider-model-picker",
    load: () =>
      import("./PluginProviderModelPicker").then(
        (module) => module.PluginProviderModelPicker,
      ),
  });

export const LazyPluginPermissionModePicker =
  sdkMember<ExperimentalPermissionModePickerProps>({
    id: "plugin-sdk-permission-mode-picker",
    load: () =>
      import("./PluginPermissionModePicker").then(
        (module) => module.PluginPermissionModePicker,
      ),
  });

export const LazyPluginBranchPicker = sdkMember<BranchPickerProps>({
  id: "plugin-sdk-branch-picker",
  load: () =>
    import("./PluginBranchPicker").then((module) => module.PluginBranchPicker),
});

export const LazyPluginFollowUpComposer = sdkMember<FollowUpComposerProps>({
  id: "plugin-sdk-follow-up-composer",
  load: () =>
    import("./plugin-sdk-thread-members").then(
      (module) => module.PluginFollowUpComposer,
    ),
});

export const LazyVoiceInputTextarea = sdkMember<
  ComponentProps<typeof VoiceInputTextarea>
>({
  id: "plugin-sdk-voice-input-textarea",
  load: () =>
    import("./plugin-sdk-thread-members").then(
      (module) => module.VoiceInputTextarea,
    ),
});

export const LazyImageLightbox = sdkMember<
  ComponentProps<typeof ImageLightbox>
>({
  id: "plugin-sdk-image-lightbox",
  load: () =>
    import("./plugin-sdk-thread-members").then(
      (module) => module.ImageLightbox,
    ),
  mountWhen: ({ isOpen, imageSrc }) => isOpen ?? imageSrc !== null,
});

export function preloadPluginSdkMembers(): void {
  for (const member of [
    LazyPluginNewThreadComposer,
    LazyPluginProviderModelPicker,
    LazyPluginPermissionModePicker,
    LazyPluginBranchPicker,
    LazyPluginFollowUpComposer,
    LazyVoiceInputTextarea,
    LazyImageLightbox,
  ]) {
    void member.preload();
  }
}
