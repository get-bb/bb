import type {
  PluginMentionProviderRegistration as Registration,
  PluginMentionSearchContext,
  ExperimentalPluginMentionImage,
} from "@get-bb/plugin-sdk";
export type MentionSearch = Omit<
  PluginMentionSearchContext,
  "experimental_signal"
> & { signal: AbortSignal };
export type MentionContext = {
  context: string;
  images?: readonly ExperimentalPluginMentionImage[];
};
export interface MentionProvider extends Pick<
  Registration,
  "id" | "label" | "triggers" | "access"
> {
  search(call: MentionSearch): ReturnType<Registration["search"]>;
  resolve(id: string): MentionContext | Promise<MentionContext>;
}
export interface Mentions {
  register(provider: MentionProvider): void;
}
