import { createContext, useContext, type ReactNode } from "react";
interface Props {
  taskId: string;
  slot: "rowBadge" | "detailSection";
}
export const TaskOutlets = createContext<((props: Props) => ReactNode) | null>(
  null,
);
export function TaskOutlet(props: Props) {
  const render = useContext(TaskOutlets);
  return render?.(props) ?? null;
}
