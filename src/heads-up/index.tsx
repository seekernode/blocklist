import "../bridge";
import React from "react";
import ReactDOM from "react-dom/client";
import { initLogging } from "@/ui/utils";
import { HeadsUp } from "./heads-up";
import "../styles.css";

initLogging();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <HeadsUp />
  </React.StrictMode>,
);
