/**
 * do-code: the heading over a new thread's composer. Every thread is in the one unnamed
 * project, so there is no project to pick here.
 */
export function DraftHeroHeadline() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col items-center">
      <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        What should we work on?
      </h1>
    </div>
  );
}
