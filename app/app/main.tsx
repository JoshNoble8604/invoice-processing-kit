import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/manrope";
import "@fontsource/space-mono/400.css";
import "@fontsource/space-mono/700.css";
import App from "./App";
import "./App.css";

// Dark unless the reviewer chose light (the Helix look); the choice is remembered on this browser.
let theme = "dark";
try { theme = localStorage.getItem("finance_theme") === "light" ? "light" : "dark"; } catch { /* storage blocked */ }
document.documentElement.dataset.theme = theme;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
