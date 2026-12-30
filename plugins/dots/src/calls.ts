import type { VoiceRequest } from "../contract";
import type { Session } from "./auth";
import { client, DotsError, type Api, type Binding } from "./api";

type Allocation = Awaited<ReturnType<Api["voice"]>>;
type Call = {
  thread: string;
  handle: string;
  session?: AbortSignal;
  remote?: Pick<Allocation, "attach" | "stop">;
  attached: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
export function createCalls(
  linked: (thread: string) => Promise<{ b: Binding; session: Session } | null>,
  target: (thread: string) => Promise<unknown>,
  signal: AbortSignal,
  refresh: (thread: string) => void,
) {
  let current: Call | undefined;
  async function end(thread?: string) {
    const call = current;
    if (!call || (thread && call.thread !== thread)) return;
    current = undefined;
    clearTimeout(call.timer);
    await call.remote?.stop().catch(() => {});
    if (!signal.aborted) refresh(call.thread);
  }
  function renew(call: Call) {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => {
      if (current === call) void end();
    }, 45000);
  }
  function check(call: Call) {
    if (current !== call || call.session?.aborted || signal.aborted)
      throw new DotsError("The call ended.");
  }
  async function run(request: VoiceRequest) {
    const { thread, handle, action } = request;
    if (action === "start") {
      if (current) throw new DotsError("End the other Dot call first.");
      const call: Call = { thread, handle, attached: false };
      current = call;
      renew(call);
      try {
        const link = await linked(thread);
        if (!link) throw new DotsError("Connect your Dot in Settings first.");
        const { b, session } = link;
        call.session = session.signal;
        check(call);
        const api = client(session, signal);
        await api.verify();
        await api.check(b);
        check(call);
        const allocation = await api.voice(b, request.offer, async () => {
          await target(thread);
          check(call);
        });
        if (current !== call) {
          await allocation.stop().catch(() => {});
          throw new DotsError("The call ended.");
        }
        call.remote = { attach: allocation.attach, stop: allocation.stop };
        check(call);
        return { answer: allocation.answer };
      } catch (e) {
        if (current === call) await end();
        throw e;
      }
    }
    const call = current;
    if (!call || call.thread !== thread || call.handle !== handle) {
      if (action === "stop") return {};
      throw new DotsError("The call is no longer active.");
    }
    if (action === "stop") {
      await end();
      return {};
    }
    try {
      await target(thread);
      check(call);
      if (action === "keep" && !call.attached)
        throw new DotsError("The call has not connected.");
      if (action === "attach") {
        if (!call.remote || call.attached)
          throw new DotsError("Could not attach this call.");
        call.attached = true;
        await call.remote.attach();
        check(call);
      }
      renew(call);
      return {};
    } catch (e) {
      if (current === call) await end();
      throw e;
    }
  }
  return { run, end };
}
