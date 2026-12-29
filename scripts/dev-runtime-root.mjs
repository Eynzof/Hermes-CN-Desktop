import { resolveAppIdentity } from "./app-identity.mjs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Dev launches and installs use the same build setting as the Rust launcher.
export function runtimeRootEnv(env = process.env) {
  return resolveAppIdentity(env).runtime_root_env;
}

export function devRuntimeRoot(env = process.env) {
  const identity = resolveAppIdentity(env);
  const root = env[identity.runtime_root_env]?.trim();
  if (root) return resolve(root);
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? env.APPDATA ?? join(homedir(), "AppData", "Roaming")
        : env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, identity.runtime_dir_name, "dev-runtime");
}
