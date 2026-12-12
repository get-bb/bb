import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Area = PluginBbSdk["files"];
type Args<K extends keyof Area> = Omit<Parameters<Area[K]>[0], "hostId">;
type Read = Omit<Args<"read">, "ref" | "rootPath"> &
  ({ ref: string; rootPath: string } | { ref?: undefined; rootPath?: string });
export interface Files {
  onHost(hostId: string): HostFiles;
  defaultHost(): HostFiles;
}
export interface HostFiles {
  write(options: Args<"write">): ReturnType<Area["write"]>;
  mkdir(options: Args<"mkdir">): ReturnType<Area["mkdir"]>;
  move(options: Args<"move">): ReturnType<Area["move"]>;
  remove(options: Args<"remove">): ReturnType<Area["remove"]>;
  createPreview(
    options: Args<"createPreview">,
  ): ReturnType<Area["createPreview"]>;
  read(options: Read): ReturnType<Area["read"]>;
  list(options: Args<"list">): ReturnType<Area["list"]>;
  listPaths(options: Args<"listPaths">): ReturnType<Area["listPaths"]>;
}
