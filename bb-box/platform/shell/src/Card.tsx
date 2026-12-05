import { Card } from "@astryxdesign/core/Card";
import type { ReactNode } from "react";

/**
 * A page before the workspace, or beside it (sign-in, approving an MCP client): one small card on
 * the body wash, as Do Code's sign-in.
 */
export function CardPage({
  children,
  width = 400,
}: {
  children: ReactNode;
  width?: number;
}) {
  return (
    <main className="card-page">
      <div className="card-page-inner">
        <Card width="100%" maxWidth={width} padding={6} elevation="low">
          {children}
        </Card>
      </div>
    </main>
  );
}
