import { showVersion } from "./version.js";

showVersion(document.getElementById("version"), () => window.__TAURI__.app.getVersion());
