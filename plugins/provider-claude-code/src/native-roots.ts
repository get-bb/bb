import path from "node:path";
import {
  defineService,
  method,
  type Client,
  type Providers,
} from "@get-bb/plugin";
import {
  experimental_filterResolvedNativeRoots,
  experimental_nativeRootsResolveInputSchema,
  experimental_nativeRootsResolveOutputSchema,
  experimental_resolveClaudePluginRoots,
  type ExperimentalClaudePluginRootsArgs,
  type ExperimentalVendorPluginRoots,
} from "@get-bb/plugin-sdk/host";

export const ClaudeNativeRoots = defineService(
  "provider-claude-code/native-roots",
  {
    resolveNativeRoots: method({
      input: experimental_nativeRootsResolveInputSchema,
      output: experimental_nativeRootsResolveOutputSchema,
      alias: "resolveNativeRoots",
    }),
  },
  { on: "host" },
);

export const CLAUDE_NATIVE_ROOTS_DECLARATION: Pick<
  Parameters<Client<typeof Providers>["register"]>[0],
  "nativeSkillRoots" | "nativeCommandRoots" | "resolvesNativeRoots"
> = {
  nativeSkillRoots: {
    project: [
      {
        path: ".claude/skills",
        ancestors: true,
        skipIfManifest: ".claude-plugin/plugin.json",
      },
    ],
  },
  nativeCommandRoots: {
    project: [".claude/commands"],
  },
  resolvesNativeRoots: true,
};

const CLAUDE_PLUGIN_MANIFEST_MARKER = ".claude-plugin/plugin.json";

type ClaudeResolvedRoot = ExperimentalVendorPluginRoots["skills"][number];

export async function resolveClaudeNativeRoots(
  args: ExperimentalClaudePluginRootsArgs,
): Promise<ExperimentalVendorPluginRoots> {
  const plugins = await experimental_resolveClaudePluginRoots(args);
  const userSkillsRoot: ClaudeResolvedRoot = {
    path: path.join(plugins.claudeDir, "skills"),
    origin: "user",
    shape: "skills",
    skipIfManifest: CLAUDE_PLUGIN_MANIFEST_MARKER,
  };
  const userCommandsRoot: ClaudeResolvedRoot = {
    path: path.join(plugins.claudeDir, "commands"),
    origin: "user",
    shape: "commands",
  };

  return experimental_filterResolvedNativeRoots(
    {
      skills: [
        userSkillsRoot,
        ...plugins.skills.filter((root) => root.path !== userSkillsRoot.path),
      ],
      commands: [
        userCommandsRoot,
        ...plugins.commands.filter(
          (root) => root.path !== userCommandsRoot.path,
        ),
      ],
    },
    { warn: console.warn },
  ).answer;
}
