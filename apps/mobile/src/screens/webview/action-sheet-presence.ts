export interface VisibleActionSheet {
  page: string;
  id: string;
}

export function presentActionSheet(
  visible: VisibleActionSheet | null,
  next: VisibleActionSheet,
): { visible: VisibleActionSheet; displaced: string | null } {
  const displaced =
    visible !== null && visible.page === next.page && visible.id !== next.id
      ? visible.id
      : null;
  return { visible: next, displaced };
}

export function settleActionSheet(
  visible: VisibleActionSheet | null,
  settled: VisibleActionSheet,
): { visible: VisibleActionSheet | null; report: boolean } {
  if (
    visible === null ||
    visible.page !== settled.page ||
    visible.id !== settled.id
  ) {
    return { visible, report: false };
  }
  return { visible: null, report: true };
}
