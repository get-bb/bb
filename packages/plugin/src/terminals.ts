import { defineService, local } from "./contract.js";

type Size = { cols: number; rows: number };
type Start =
  | { mode: "shell" }
  | { mode: "command"; command: string }
  | { mode: "argv"; argv: string[] };
export type TerminalOptions = Size & {
  id?: string;
  title?: string;
  start?: Start;
};
type State = {
  status: "starting" | "running" | "disconnected" | "exited";
  exitCode: number | null;
  closeReason:
    | "user"
    | "process-exit"
    | "daemon-disconnect"
    | "environment-destroyed"
    | "thread-archived"
    | "thread-deleted"
    | "open-timeout"
    | null;
};
export type TerminalSession = State &
  Size & {
    id: string;
    threadId: string | null;
    environmentId: string | null;
    hostId: string;
    title: string;
    initialCwd: string;
    createdAt: number;
    updatedAt: number;
    lastUserInputAt: number | null;
  };
export type TerminalOutput = State & {
  chunks: { seq: number; dataBase64: string }[];
  nextSeq: number;
  truncated: boolean;
};
type Sessions = Promise<{ sessions: TerminalSession[] }>;
type Session = Promise<TerminalSession>;

export const Terminals = defineService("terminals", {
  listForThread: local<(threadId: string, signal?: AbortSignal) => Sessions>(),
  listForEnvironment:
    local<(environmentId: string, signal?: AbortSignal) => Sessions>(),
  listOnHost:
    local<
      (
        hostId: string,
        input?: { cwd?: string },
        signal?: AbortSignal,
      ) => Sessions
    >(),
  createForThread:
    local<
      (
        threadId: string,
        input: TerminalOptions & { environmentId?: string },
      ) => Session
    >(),
  createForEnvironment:
    local<(environmentId: string, input: TerminalOptions) => Session>(),
  createOnHost:
    local<
      (
        hostId: string,
        input: TerminalOptions & { cwd: string | null },
      ) => Session
    >(),
  get: local<(terminalId: string, signal?: AbortSignal) => Session>(),
  rename: local<(terminalId: string, title: string) => Session>(),
  resize: local<(terminalId: string, input: Size) => Session>(),
  input:
    local<(terminalId: string, input: { dataBase64: string }) => Session>(),
  output:
    local<
      (
        terminalId: string,
        query?: { limitChunks?: number; sinceSeq?: number; tailBytes?: number },
        signal?: AbortSignal,
      ) => Promise<TerminalOutput>
    >(),
  restart: local<(terminalId: string) => Session>(),
  close:
    local<
      (terminalId: string, input: { mode: "force" | "if-clean" }) => Session
    >(),
});
