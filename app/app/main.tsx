import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";

// Light unless the reviewer chose dark; the choice is remembered on this browser.
let theme = "light";
try { theme = localStorage.getItem("finance_theme") === "dark" ? "dark" : "light"; } catch { /* storage blocked */ }
document.documentElement.dataset.theme = theme;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
