// do-code: a thread's row names the repository the thread works in, as git says it (the
// server's `doCodeRepository`), after a repository's mark. Its initials were drawn here once,
// and "RO" (repo) read as read-only. A thread that works in no repository has neither.
import { FolderGit2Icon } from "~/lib/icons";
import { cn } from "~/lib/utils";

export function RepositoryTile(props: {
  name: string;
  className?: string | undefined;
}) {
  return (
    <FolderGit2Icon
      aria-hidden="true"
      data-repository-tile={props.name}
      className={cn("size-4 shrink-0 text-muted-foreground", props.className)}
    />
  );
}
