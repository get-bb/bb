import { useExperiment } from "@get-bb/plugin/experimental-ui";
import { Sharing } from "@get-bb/plugin/experimental";
import { useService, type AppContext } from "@get-bb/plugin/app";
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
export type Shared = Result<"shared">;
export type LogEntry = Result<"log">["entries"][number];

/** A thread, a project, or the whole bb when it names neither. */
export type Place = { threadId?: string; projectId?: string };

export function useMe(): Me | undefined {
  const sharing = useService(Sharing);
  const on = useExperiment("sharing");
  return useLive(on ? "me" : null, () => sharing.me()).value;
}

/** Everyone, also those who left, so that old names still show. */
export function usePeople(): readonly Person[] {
  const sharing = useService(Sharing);
  const several = useMe()?.several === true;
  const { value } = useLive(several ? "people" : null, () => sharing.list());
  return value?.people ?? [];
}

/** The other people who have each thread open now. */
export function useWhoIsHere(): ReadonlyMap<string, readonly Person[]> {
  const sharing = useService(Sharing);
  const me = useMe();
  const people = usePeople();
  const { value } = useLive(me?.several ? "presence" : null, () =>
    sharing.presence(),
  );
  return useMemo(() => {
    const here = new Map<string, Person[]>();
    for (const { personId, threadIds } of value?.people ?? []) {
      const person = people.find(({ id }) => id === personId);
      if (person === undefined || personId === me?.person?.id) continue;
      for (const threadId of threadIds)
        here.set(threadId, [...(here.get(threadId) ?? []), person]);
    }
    return here;
  }, [me, people, value]);
}

export type Question = Result<"questions">["questions"][number];

/** What agents wait for in each thread, and whose message it is about. */
export function useQuestions(): readonly Question[] {
  const sharing = useService(Sharing);
  const several = useMe()?.several === true;
  const { value } = useLive(several ? "questions" : null, () =>
    sharing.questions(),
  );
  return value?.questions ?? [];
}

/** Who each waiting thread asks: "you", or somebody's name. */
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

/** Change something, show why if it fails, and read again what is on screen. */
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
