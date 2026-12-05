import type { ReactNode } from "react";
export function CardPage({
  children,
  width = 384,
  setup = false,
}: {
  children: ReactNode;
  width?: number;
  setup?: boolean;
}) {
  if (setup)
    return (
      <main className="setup">
        <header>bb box</header>
        <div className="setup-body">{children}</div>
      </main>
    );
  return (
    <main className="card-page">
      <div className="card-page-inner">
        <div className="entry-card" style={{ maxWidth: width }}>
          {children}
        </div>
      </div>
    </main>
  );
}
