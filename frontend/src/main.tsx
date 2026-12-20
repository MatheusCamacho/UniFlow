import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { rememberAndroidLaunch } from "./lib/androidLaunch";
import "./styles/index.css";

rememberAndroidLaunch();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Registro SW silencioso em dev
    });
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
