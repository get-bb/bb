// A thread's panels in the page: its terminals, its files and its repository, on its machine,
// from the machines and git plugins' operations called as the signed-in person. See
// docs/backend-for-front.md, "Machines: terminal, files, diff, previews".
import { createFiles } from "./files.ts";
import { createLooks, type Looks } from "./looks.ts";
import { createPlaces, type Call } from "./places.ts";
import { createRepository } from "./repository.ts";
import { createTerminals } from "./terminals.ts";

export * from "./files.ts";
export * from "./looks.ts";
export * from "./patch.ts";
export * from "./places.ts";
export * from "./repository.ts";
export * from "./terminalOutput.ts";
export * from "./terminals.ts";

/** How long a terminal must have been left alone after it was typed into. */
const TYPED_QUIET_MS = 1_500;

export type PanelsOptions = {
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call: Call;
  /** The status a refused call was answered with; undefined for one that got no answer at all. */
  statusOf(error: unknown): number | undefined;
  /** What the page holds of its threads, and what happens in them: see `looks.ts`. */
  looks?: Looks;
};

export type Panels = ReturnType<typeof createPanels>;

export function createPanels(options: PanelsOptions) {
  const looks = options.looks ?? createLooks();
  const places = createPlaces({ call: options.call, looks });
  /** The timers that wait for each thread's terminals to go quiet. */
  const typing = new Map<string, ReturnType<typeof setTimeout>>();
  const typed = (threadId: string) => {
    clearTimeout(typing.get(threadId));
    typing.set(
      threadId,
      setTimeout(() => {
        typing.delete(threadId);
        // Typing into a terminal may have changed the repository: whoever shows it looks once.
        looks.tell(threadId, "work");
      }, TYPED_QUIET_MS),
    );
  };
  return {
    looks,
    places,
    files: createFiles({ call: options.call, places }),
    repository: createRepository({ call: options.call, places, looks }),
    terminals: createTerminals({
      call: options.call,
      statusOf: options.statusOf,
      places,
      typed,
    }),
  };
}
