import { UiProvider } from "@bb-box/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { useAppearance } from "./appearance.ts";
import "./styles.css";

/** bb box's look (@bb-box/ui), light, dark or as the system is, as the person chose. */
function Root() {
  return (
    <UiProvider mode={useAppearance()}>
      <App />
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
