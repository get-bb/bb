import { System } from "@get-bb/plugin";
import { Sharing } from "@get-bb/plugin/bb-only";
import { useObserve, useService, type AppContext } from "@get-bb/plugin/app";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { messageOf, refreshLive, useLive } from "./live";

export type SharingClient = AppContext<readonly [typeof Sharing]>["sharing"];
type Result<K extends keyof SharingClient> = Awaited<
  ReturnType<SharingClient[K]>
>;
export type Me = Result<"me">;
export type Person = Result<"list">["people"][number];
export type Access = Result<"access">;
export type Invite = Access["invites"][number];
export type Role = Access["role"];
export type Machine = Access["machines"][number];
export type ThreadMachines = NonNullable<Access["threadMachines"]>;
export type Shared = Result<"shared">;
export type LogEntry = Result<"log">["entries"][number];

export type Place = { threadId?: string; projectId?: string };

export function useMe(): Me | undefined {
  const sharing = useService(Sharing);
  const on =
    useObserve(useService(System).observe()).data?.experiments.sharing === true;
  return useLive(on ? "me" : null, () => sharing.me()).value;
}

export function usePeople(): readonly Person[] {
  const sharing = useService(Sharing);
  const several = useMe()?.several === true;
  const { value } = useLive(several ? "people" : null, () => sharing.list());
  return value?.people ?? [];
}

export function useWhoIsHere(): ReadonlyMap<string, readonly Person[]> {
  const sharing = useService(Sharing);
  const me = useMe();
  const people = usePeople();
  const { value } = useLive(me?.several ? "presence" : null, () =>
    sharing.presence(),
  );
  return useMemo(() => {
    const here = new Map<string, Person[]>();
    for (const person of people) {
      if (person.id === me?.person?.id) continue;
      const seen = value?.people.find(({ personId }) => personId === person.id);
      for (const threadId of seen?.threadIds ?? [])
        here.set(threadId, [...(here.get(threadId) ?? []), person]);
    }
    return here;
  }, [me, people, value]);
}

export type Question = Result<"questions">["questions"][number];

export function useQuestions(): readonly Question[] {
  const sharing = useService(Sharing);
  const several = useMe()?.several === true;
  const { value } = useLive(several ? "questions" : null, () =>
    sharing.questions(),
  );
  return value?.questions ?? [];
}

export function useAsks(): ReadonlyMap<string, string> {
  const me = useMe()?.person?.id;
  const people = usePeople();
  const questions = useQuestions();
  return useMemo(
    () =>
      new Map(
        questions.map(({ personId, threadId }) => [
          threadId,
          personId === me
            ? "you"
            : (people.find(({ id }) => id === personId)?.name ?? "someone"),
        ]),
      ),
    [me, people, questions],
  );
}

export function useChange(): {
  busy: boolean;
  change<T>(work: () => Promise<T>): Promise<T | undefined>;
} {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    async change(work) {
      setBusy(true);
      try {
        return await work();
      } catch (reason) {
        toast.error(messageOf(reason));
        return undefined;
      } finally {
        setBusy(false);
        refreshLive();
      }
    },
  };
}
