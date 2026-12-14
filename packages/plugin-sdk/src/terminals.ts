import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["terminals"];
type Args<K extends keyof Api> = Omit<Parameters<Api[K]>[0], "terminalId">;
type Session = Awaited<ReturnType<Api["get"]>>;
export interface Terminals {
  create(options: Parameters<Api["create"]>[0]): Promise<CreatedTerminal>;
  list: Api["list"];
  get(terminalId: string, options?: Args<"get">): Promise<Session>;
  rename(terminalId: string, title: Args<"rename">["title"]): Promise<Session>;
  resize(terminalId: string, options: Args<"resize">): Promise<Session>;
  input(terminalId: string, options: Args<"input">): Promise<Session>;
  output(
    terminalId: string,
    options?: Args<"output">,
  ): ReturnType<Api["output"]>;
  restart(terminalId: string): Promise<Session>;
  close(terminalId: string, options: Args<"close">): Promise<Session>;
}
export interface CreatedTerminal {
  readonly id: string;
  readonly initial: Session;
}

export interface AppTerminals {
  observe(
    terminalId: string,
  ): import("./client.js").Observable<
    import("./resources.js").ResourceSnapshot<Session>
  >;
  output: Terminals["output"];
}
