export function sortProjectsByFrecency<
  T extends { readonly frecencyScore: number },
>(projects: readonly T[]): T[] {
  return projects
    .map((project, index) => ({ project, index }))
    .sort(
      (left, right) =>
        right.project.frecencyScore - left.project.frecencyScore ||
        left.index - right.index,
    )
    .map(({ project }) => project);
}
