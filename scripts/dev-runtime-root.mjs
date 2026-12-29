import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Dev launches and installs use the same build setting as the Rust launcher.
export function runtimeRootEnv(env = process.env) {
  return env.HERMES_DESKTOP_RUNTIME_ROOT_ENV || "HERMES_DESKTOP_RUNTIME_ROOT";
}

export function devRuntimeRoot(env = process.env) {
  const root = env[runtimeRootEnv(env)];
  if (root) return resolve(root);
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? env.APPDATA ?? join(homedir(), "AppData", "Roaming")
        : env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, "cn.org.hermesagent.desktop", "dev-runtime");
}
