import "@sandtable/ui/theme.css";
import "./global.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { site } from "./content.ts";

const element = document.getElementById("root");
if (!element) throw new Error("index.html has no #root element");
createRoot(element).render(
  <StrictMode>
    <App site={site} />
  </StrictMode>,
);
