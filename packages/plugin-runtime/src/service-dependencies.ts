export class ServiceDependencies {
  private readonly consumers = new Map<string, Set<string>>();

  link(owner: string, consumer: string) {
    const children = this.consumers.get(owner) ?? new Set<string>();
    children.add(consumer);
    this.consumers.set(owner, children);
  }

  unlink(owner: string, consumer: string) {
    const children = this.consumers.get(owner);
    children?.delete(consumer);
    if (!children?.size) this.consumers.delete(owner);
  }

  direct(owner: string): Iterable<string> {
    return this.consumers.get(owner) ?? [];
  }

  dependentFirst(roots: Iterable<string>) {
    const order = new Set<string>();
    const visiting = new Set<string>();
    const visit = (id: string) => {
      if (order.has(id)) return;
      if (visiting.has(id)) {
        const path = [...visiting];
        throw Error(
          "Cyclic Context dependency: " +
            [...path.slice(path.indexOf(id)), id].join(" -> "),
        );
      }
      visiting.add(id);
      for (const child of this.direct(id)) visit(child);
      visiting.delete(id);
      order.add(id);
    };
    for (const id of roots) visit(id);
    return order;
  }
}
