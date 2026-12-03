import { type CallContext, deny, type ServerApi, threads } from "@do-code/plugin";

/**
 * Threads are single player: only whoever created a thread makes it act, and a member who reads
 * it does not reach its computer in any way (its terminals, its files, its repository). A call
 * from anyone else is refused, in words. Work nobody asked for (the system, no person) is the
 * thread's own.
 */
export async function onlyItsCreator(bb: ServerApi, { caller }: CallContext) {
  if (caller.user === null || bb.thread === null) return;
  const info = await bb.thread.info();
  // Whose the thread is: its owner (a sub-thread's is its parent's), else whoever created it.
  const people = await bb
    .call(threads.collaborators, { threadId: info.id })
    .then((found) => found.people)
    .catch(() => []);
  const owner = people.find((one) => one.role === "owner");
  const creator = owner?.userId ?? info.createdBy;
  if (creator !== null && caller.user === creator) return;
  deny(`Only ${owner?.name ?? "the person"}, who created this thread, can reach its computer.`);
}
