import type { AcpLaunchSpec } from "@get-bb/plugin-sdk/provider-bridge/acp";

type AcpNativeSkillRoots = NonNullable<AcpLaunchSpec["nativeSkillRoots"]>;

export interface AcpRegistryAgentHint {
  signInCommand?: string;
  installUrl?: string;
  fork?: "none" | "tip";
  nativeSkillRoots?: AcpNativeSkillRoots;
}

export const ACP_REGISTRY_AGENT_HINTS: Readonly<
  Record<string, AcpRegistryAgentHint>
> = {
  qoder: {
    signInCommand: "qoder login",
    installUrl: "https://docs.qoder.com/cli/acp",
    fork: "tip",
    nativeSkillRoots: {
      user: [".qoder/skills"],
      project: [".qoder/skills", { path: ".agents/skills", ancestors: true }],
    },
  },
};
