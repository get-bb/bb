import type { NativeRootsResolveAnswer } from "@get-bb/plugin/host";

export type AcpNativeRootsEnvironment = Readonly<
  Record<string, string | undefined>
>;

export interface AcpNativeRootsResolverArgs {
  cwd: string | null;
  homeDir: string;
  env: AcpNativeRootsEnvironment;
}

export type AcpResolvedSkillRoot = NonNullable<
  NativeRootsResolveAnswer["skills"]
>[number];

export type AcpNativeRootsResolver = (
  args: AcpNativeRootsResolverArgs,
) => Promise<NativeRootsResolveAnswer>;
