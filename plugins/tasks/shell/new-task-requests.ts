import { useEffect, useRef } from "react";

const shells = new Set<() => void>();
let pending = false;

export function requestNewTask(openTasksPage: () => void): void {
  const latest = [...shells].at(-1);
  if (latest !== undefined) {
    latest();
    return;
  }
  pending = true;
  openTasksPage();
}

export function useNewTaskRequests(open: () => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const handle = () => openRef.current();
    shells.add(handle);
    if (pending) {
      pending = false;
      handle();
    }
    return () => {
      shells.delete(handle);
    };
  }, []);
}
