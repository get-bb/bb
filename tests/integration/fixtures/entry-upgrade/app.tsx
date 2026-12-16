import { lazy, Suspense } from "react";
import { appBundle, previewPanel } from "./inputs.js";

const original = await import(appBundle);
const entry = previewPanel ? original.default : original.app;
const Panel = lazy(() => import("./panel.js"));

export default {
  ...entry,
  setup(builder, ...args) {
    entry.setup(builder, ...args);
    builder.slots.navPanel({
      id: "archive",
      title: "Archive",
      path: "archive",
      icon: "Archive",
      component({ subPath }) {
        return (
          <Suspense fallback="Opening archive…">
            <Panel
              path={subPath}
              directory={previewPanel ? original.client : undefined}
            />
          </Suspense>
        );
      },
    });
  },
};
