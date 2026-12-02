import { connect } from "@bb-next/app-kit/frontend";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
root.render(<p className="notice">Opening Agents…</p>);
void connect().then((bb) => root.render(<App bb={bb} />));
