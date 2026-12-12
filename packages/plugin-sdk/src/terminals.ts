import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["terminals"];
type Args<K extends keyof Api> = Omit<Parameters<Api[K]>[0], "terminalId">;
type Session = Awaited<ReturnType<Api["get"]>>;
export interface Terminals {
  byId(id: string): Terminal;
  create(options: Parameters<Api["create"]>[0]): Promise<CreatedTerminal>;
  list: Api["list"];
}
export interface Terminal {
  readonly id: string;
  get(options?: Args<"get">): Promise<Session>;
  rename(title: Args<"rename">["title"]): Promise<Session>;
  resize(options: Args<"resize">): Promise<Session>;
  input(options: Args<"input">): Promise<Session>;
  output(options?: Args<"output">): ReturnType<Api["output"]>;
  restart(): Promise<Session>;
  close(options: Args<"close">): Promise<Session>;
}
export interface CreatedTerminal extends Terminal {
  readonly initial: Session;
}

export interface AppTerminals {
  byId(id: string): AppTerminal;
}
export type AppTerminal = import("./resources.js").AppResource<Session> & {
  output: Terminal["output"];
};
