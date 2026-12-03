// do-code: a thread's row names the repository the thread works in, as git says it (the
// server's `doCodeRepository`), with the tile the app gives a project that has no icon of its
// own. A thread that works in no repository has neither.
import { projectMonogram } from "../../projectIdentity";
import { ProjectMonogram } from "../ProjectMonogram";

export function RepositoryTile(props: { name: string; className?: string | undefined }) {
  return <ProjectMonogram text={projectMonogram(props.name)} className={props.className} />;
}
