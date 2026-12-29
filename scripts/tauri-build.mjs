import { prepareTauriConfig } from "./app-identity.mjs";

// Keep the CLI in this process and pass paths as arguments, including spaces
// on Windows. Community builds get exactly the original command line.
process.argv.splice(2, 0, "build", ...prepareTauriConfig());
await import("@tauri-apps/cli/tauri.js");
