export function versionProblems(before, after) {
  return Object.entries(before).flatMap(([name, old]) => {
    const next = after[name];
    if (next === undefined) return [];
    const changed = Object.keys(old.members).filter(
      (member) => next.members[member] !== old.members[member],
    );
    const removed = changed.filter((member) => !next.members[member]);
    const added = Object.keys(next.members).filter(
      (member) => !old.members[member],
    );
    if (!changed.length && !added.length) return [];
    const [was, now] = [old.version, next.version].map((version) =>
      version.split(".").map(Number),
    );
    const major = now[0] > was[0];
    const minor = now[0] === was[0] && now[1] > was[1];
    if (major || (minor && (!removed.length || was[0] === 0))) return [];
    return [
      removed.length
        ? `${name} ${next.version} no longer has ${removed.join(", ")}. Set the version to "${was[0] === 0 ? `0.${was[1] + 1}` : `${was[0] + 1}.0`}".`
        : `${name} ${next.version} changed ${[...changed, ...added].join(", ")}. Set the version to "${was[0]}.${was[1] + 1}", or to "${was[0] + 1}.0" if a plugin written for ${old.version} would break.`,
    ];
  });
}
