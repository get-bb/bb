import type { EnvironmentProject } from "~/model/state/shell";

import { projectMonogram } from "../projectIdentity";
import { ProjectMonogram } from "./ProjectMonogram";

// do-code: the server's one project has no favicon or icon of its own (it refuses to look one
// up), so the app always showed it as the monogram of its title. This draws that directly.
export type ProjectFaviconProject = Pick<EnvironmentProject, "title">;
export function ProjectFavicon(input: {
  project: ProjectFaviconProject;
  className?: string | undefined;
}) {
  return (
    <ProjectMonogram
      text={projectMonogram(input.project.title)}
      className={input.className}
    />
  );
}
