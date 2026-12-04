import { UiProvider } from "@bb-box/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// bb box's look (@bb-box/ui); light or dark as the system is, and the frames are told which.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UiProvider mode="system">
      <App />
    </UiProvider>
  </StrictMode>,
);
