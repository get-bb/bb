import {
  currentPlatform,
  installRuntime,
  type InstallOptions,
  type RuntimeRelease,
} from "./installer.js";

export const runtimeRelease: RuntimeRelease = {
  package: "dev-browser",
  version: "1.0.0",
  registry: "https://registry.npmjs.org",
  repository: "SawyerHood/dev-browser",
  artifacts: {
    "linux-x64":
      "564b0c85eb653d8a04fc3c2dabe1f3bbfb56c976843c5cd14102855e4ef4381f",
    "linux-arm64":
      "3b925d89fc8e4627374045c695b0bfd06a6466196e360e7770d8b55020c6aacf",
    "darwin-x64":
      "bbc851cdb31536f2245eb97a027e198b453541d50f172024d56d4d07a23832fc",
    "darwin-arm64":
      "24ba8a8841add1f15576b28c57b6ea78addc7f8828f2379db3460f7993d30d63",
  },
};

export interface ResolvedRuntime {
  readonly binary: string;
  readonly version: string;
  readonly source: "release" | "developer-artifact";
}

export async function resolveRuntime(args: {
  dataDir: string;
  signal: AbortSignal;
  release?: RuntimeRelease;
  env?: NodeJS.ProcessEnv;
  onProgress?: InstallOptions["onProgress"];
}): Promise<ResolvedRuntime> {
  const release = args.release ?? runtimeRelease;
  const platform = currentPlatform();
  if (platform === null)
    throw new Error(
      `DevBrowser has no runtime for ${process.platform}-${process.arch}; choose a Linux or macOS browser host.`,
    );
  const installed = await installRuntime({
    release,
    dataDir: args.dataDir,
    platform,
    signal: args.signal,
    ...(args.env === undefined ? {} : { env: args.env }),
    ...(args.onProgress === undefined ? {} : { onProgress: args.onProgress }),
  });
  return {
    binary: installed.binary,
    version: release.version,
    source: "release",
  };
}
