// Shared by build.rs, the Tauri CLI wrapper and Vite. No package dependencies.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
export const community = Object.freeze(JSON.parse(read("src/identity/defaults.json")));
const tauri = JSON.parse(read("tauri.conf.json"));
const legacy = {
  shell_update_endpoint: "HERMES_BAKED_SHELL_UPDATE_ENDPOINT",
  runtime_base_url: "HERMES_RUNTIME_UPDATE_BASE_URL_DEFAULT",
  ui_base_url: "HERMES_UI_UPDATE_BASE_URL_DEFAULT",
  runtime_public_key_pem: "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT",
  ui_public_key_pem: "HERMES_UI_UPDATE_PUBLIC_KEY_PEM_DEFAULT",
};
const urlFields = ["site_base_url", "release_manifest_url", "runtime_base_url", "ui_base_url", "download_url", "shell_update_endpoint"];
// These three defaults form a pinned community source. A different value isolates the build.
const hubFields = ["model_catalog_url", "skills_registry_url", "skills_registry_root_key"];
const sourceFields = [...urlFields, "control_hosts", "download_hosts", "update_repository", ...hubFields];
const updateFields = [
  ...sourceFields,
  "updater_pubkey",
  "runtime_public_key_pem",
  "runtime_legacy_public_key_pem",
  "ui_public_key_pem",
  "remote_config_public_key_pem",
];
const digest = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);

const CONTROL_CHARS = /[\x00-\x1f\x7f\u2028\u2029]/;
const PEM_CONTROL_CHARS = /[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/;

function check(valid, field) {
  if (!valid) throw new Error("Invalid desktop identity field: " + field);
}

function checkedUrl(value, field) {
  check(!CONTROL_CHARS.test(value), field);
  const url = new URL(value);
  check(url.protocol === "https:" && !url.username && !url.password, field);
  return url;
}

function normalizeIdentitySourceValue(field, value) {
  const raw = (value || "").trim();
  if (!raw) return "";
  if (urlFields.includes(field)) {
    try {
      return new URL(raw).toString().replace(/\/+$/, "");
    } catch {
      return raw.replace(/\/+$/, "");
    }
  }
  if (field === "control_hosts" || field === "download_hosts") {
    return raw.toLowerCase();
  }
  return raw;
}

function isSeparateSourceField(field, value) {
  const normalized = normalizeIdentitySourceValue(field, value);
  const expected = normalizeIdentitySourceValue(field, community[field]);
  if (normalized === expected) return false;
  if (field === "shell_update_endpoint" && normalized) {
    try {
      const host = checkedUrl(normalized, field).hostname.toLowerCase();
      const allowedHosts = community.control_hosts
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      if (allowedHosts.includes(host)) return false;
    } catch {
      return true;
    }
  }
  return true;
}

export function isCommunityPromosDisabled(env = process.env) {
  const raw = env?.HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

/**
 * Single unified community isolation predicate shared by Rust (`build.rs` -> `APP_IDENTITY`)
 * and Vite (`webIdentity`): returns true whenever the build is separated from the official
 * community trust domain (custom bundle ID, ANY non-official source/site/UI/runtime origin,
 * or explicit `HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS=1`).
 */
export function isCommunityBuildIsolated(identity, env = process.env) {
  if (isCommunityPromosDisabled(env)) return true;
  if (identity.app_identifier !== community.app_identifier) return true;
  return sourceFields.some((field) => isSeparateSourceField(field, identity[field]));
}

export function resolveAppIdentity(env = process.env) {
  const input = {};
  for (const field of Object.keys(community)) {
    const value = env["HERMES_DESKTOP_" + field.toUpperCase()]?.trim() || (legacy[field] && env[legacy[field]]?.trim());
    if (value) input[field] = value;
  }
  const id = input.app_identifier ?? community.app_identifier;
  const custom = id !== community.app_identifier;
  const identity = { ...community };
  if (custom) {
    // NSIS uses productName as its install folder and uninstall registry key.
    // A bundle ID alone must be sufficient for a safe side-by-side build.
    const tag = digest(id);
    Object.assign(identity, {
      app_identifier: id,
      product_name: input.product_name ?? id,
      window_title: input.product_name ?? id,
      runtime_dir_name: id,
      runtime_root_env: "DESKTOP_" + tag.toUpperCase() + "_RUNTIME_ROOT",
      install_data_dir: "app-" + tag + "-data",
      windows_mutex_prefix: id,
      autostart_label: id + ".autostart",
      windows_run_value: id,
      linux_autostart_file: id + ".desktop",
      ui_scheme: "app-" + tag,
      toolbar_id: id + ".titlebar",
      keyring_service_prefix: id,
    });
  }
  for (const field of Object.keys(identity)) {
    if (updateFields.includes(field)) continue;
    const value = input[field] ?? identity[field];
    if (custom) {
      check(value.toLowerCase() !== community[field].toLowerCase(), field);
    } else if (field !== "runtime_root_env") {
      check(value === community[field], field + " requires HERMES_DESKTOP_APP_IDENTIFIER");
    }
    identity[field] = value;
  }
  for (const field of ["app_identifier", "runtime_dir_name", "install_data_dir", "windows_mutex_prefix",
    "autostart_label", "windows_run_value", "linux_autostart_file", "toolbar_id", "keyring_service_prefix"]) {
    check(/^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)*$/i.test(identity[field]), field);
  }
  check(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(id), "app_identifier");
  check(/^[a-z][a-z0-9-]{1,62}$/.test(identity.ui_scheme) &&
    !["http", "https", "file", "tauri", "ipc", "asset", "data", "javascript", "blob", "about", "ws", "wss", "vbscript", "ftp", "mailto"].includes(identity.ui_scheme), "ui_scheme");
  check(/^[A-Za-z_][A-Za-z0-9_]*$/.test(identity.runtime_root_env), "runtime_root_env");
  check(/^[\p{L}\p{N} _.-]+$/u.test(identity.product_name) && !identity.product_name.endsWith("."), "product_name");
  check(!CONTROL_CHARS.test(identity.window_title), "window_title");

  // Official builds may select the staging control plane. A different trust
  // domain starts empty, including verification keys and the GitHub fallback.
  const separate = custom || sourceFields.some((field) => {
    if (!input[field]) return false;
    return isSeparateSourceField(field, input[field]);
  });
  for (const field of updateFields) {
    identity[field] = input[field] ?? (separate ? "" : community[field]);
  }
  // An explicit runtime key set replaces both community keys, including for staging.
  if (input.runtime_public_key_pem || input.runtime_legacy_public_key_pem) {
    identity.runtime_public_key_pem = input.runtime_public_key_pem ?? "";
    identity.runtime_legacy_public_key_pem = input.runtime_legacy_public_key_pem ?? "";
  }
  // Validate raw PEM env input before isolation clearing so malformed env values still fail fast.
  if (input.remote_config_public_key_pem) {
    check(!PEM_CONTROL_CHARS.test(input.remote_config_public_key_pem), "remote_config_public_key_pem");
  }
  // Unified pure/isolated build guard: ANY isolated build (custom bundle ID, non-official
  // site/UI/runtime/source origin, or HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS=1) MUST clear
  // `remote_config_public_key_pem` in Rust to stay 100% aligned with Vite isolation.
  if (isCommunityBuildIsolated(identity, env)) {
    identity.remote_config_public_key_pem = "";
    for (const field of hubFields) identity[field] = "";
  }
  for (const field of urlFields) {
    if (identity[field]) checkedUrl(identity[field], field);
  }
  if (identity.shell_update_endpoint && !identity.control_hosts) {
    identity.control_hosts = new URL(identity.shell_update_endpoint).hostname;
  }
  for (const field of ["control_hosts", "download_hosts"]) {
    if (!identity[field]) continue;
    for (const host of identity[field].split(",")) {
      check(/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host), field);
    }
  }
  if (identity.update_repository) {
    const parts = identity.update_repository.split("/");
    check(
      parts.length === 2 &&
        parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== ".."),
      "update_repository",
    );
  }
  check(!CONTROL_CHARS.test(identity.updater_pubkey), "updater_pubkey");
  for (const field of ["runtime_public_key_pem", "runtime_legacy_public_key_pem"]) {
    check(!PEM_CONTROL_CHARS.test(identity[field]), field);
  }
  check(!PEM_CONTROL_CHARS.test(identity.ui_public_key_pem), "ui_public_key_pem");
  check(!PEM_CONTROL_CHARS.test(identity.remote_config_public_key_pem), "remote_config_public_key_pem");
  return identity;
}

const SHANGHAI_HUB_BASE_URL = community.skills_registry_url;

// Only expose fields needed by the renderer. Changing the distribution site
// must never implicitly redirect usage reports to the new host.
export function webIdentity(identity, env = process.env) {
  const site = normalizeIdentitySourceValue("site_base_url", identity.site_base_url);
  const promosDisabled = isCommunityPromosDisabled(env);
  const isolated = isCommunityBuildIsolated(identity, env);
  const communityFeaturesEnabled = !isolated;
  const exposeSiteConfigUrls =
    !promosDisabled && Boolean(site) && (!isolated || site !== community.site_base_url);
  return {
    releaseManifestUrl: identity.release_manifest_url,
    runtimeBaseUrl: identity.runtime_base_url,
    downloadUrl: identity.download_url,
    controlHosts: identity.control_hosts.split(",").filter(Boolean),
    windowsOrigin: `http://${identity.ui_scheme}.localhost`,
    aboutUrl: exposeSiteConfigUrls ? site + "/config/about.json" : "",
    changelogUrl: exposeSiteConfigUrls ? site + "/config/changelog.json" : "",
    providerCatalogUrl: exposeSiteConfigUrls ? site + "/api/provider-catalog.json" : "",
    communityFeedUrl: communityFeaturesEnabled ? "https://hermesagent.org.cn/api/community.json" : "",
    telemetryUrl: communityFeaturesEnabled ? `${SHANGHAI_HUB_BASE_URL}/api/v1/telemetry` : "",
    remoteConfigManifestUrl: communityFeaturesEnabled
      ? `${SHANGHAI_HUB_BASE_URL}/config/v1/manifest.json`
      : "",
    remoteConfigManifestFallbackUrls:
      communityFeaturesEnabled && site ? [site + "/config/v1/manifest.json"] : [],
    remoteConfigCanaryManifestUrl: communityFeaturesEnabled
      ? `${SHANGHAI_HUB_BASE_URL}/config/v1/manifest.canary.json`
      : "",
    remoteConfigCanaryManifestFallbackUrls:
      communityFeaturesEnabled && site ? [site + "/config/v1/manifest.canary.json"] : [],
    communityFeaturesEnabled,
  };
}

// The checked-in, runnable Community scripts are also the rendering templates.
// Fail the build on template drift. Do not overwrite files in the source tree.
function substitute(source, original, replacement, count) {
  check(source.split(original).length === count + 1, "installer template " + original);
  return source.replaceAll(original, () => replacement);
}

export function renderWindowsScripts(identity) {
  let helper = read("installer/nsis/install-process.ps1");
  let hooks = read("installer/nsis/hooks.nsh");
  let launch = read("scripts/templates/windows-hot-update-launch.ps1");
  helper = substitute(helper, community.runtime_dir_name + "\\runtime", identity.runtime_dir_name + "\\runtime", 2);
  helper = substitute(helper, "'data'", "'" + identity.install_data_dir + "'", 2);
  // Replace Run value and install-data paths before product_name so a custom
  // display name containing the legacy Run key cannot perturb later counts.
  hooks = substitute(hooks, community.windows_run_value, identity.windows_run_value, 3);
  hooks = substitute(hooks, "$INSTDIR\\data", "$INSTDIR\\" + identity.install_data_dir, 6);
  hooks = substitute(hooks, community.product_name, identity.product_name, 1);
  launch = substitute(launch, "$env:" + community.runtime_root_env, "$env:" + identity.runtime_root_env, 1);
  if (identity.runtime_dir_name !== identity.app_identifier) {
    // Both wipe actions already require explicit confirmation. Always run
    // under SetShellVarContext current so per-machine installs clean %APPDATA%.
    const eol = hooks.includes("\r\n") ? "\r\n" : "\n";
    const cleanup = 'RMDir /r "$APPDATA\\' + identity.runtime_dir_name + '\\runtime"';
    hooks = substitute(
      hooks,
      'RMDir /r "$APPDATA\\${BUNDLEID}"',
      'RMDir /r "$APPDATA\\${BUNDLEID}"' + eol + "    " + cleanup,
      1,
    );
    hooks = substitute(
      hooks,
      "hermes_keep_userdata:",
      "hermes_keep_userdata:" +
        eol +
        "    SetShellVarContext current" +
        eol +
        "    " +
        cleanup +
        eol +
        "    !insertmacro SetContext",
      1,
    );
  }
  if (identity.runtime_root_env !== community.runtime_root_env) {
    // A prefix alone also matches a sibling such as "data-two" for "data".
    launch = substitute(launch, "StartsWith($runtime,", "StartsWith($runtime.TrimEnd('\\') + '\\',", 1);
  }
  return { "hooks.nsh": hooks, "install-process.ps1": helper, "windows-hot-update-launch.ps1": launch };
}

function overlay(identity) {
  const custom = identity.app_identifier !== community.app_identifier;
  const plugins = { updater: { pubkey: identity.updater_pubkey } };
  if (!custom) return identity.updater_pubkey === community.updater_pubkey ? undefined : { plugins };
  return {
    identifier: identity.app_identifier,
    productName: identity.product_name,
    mainBinaryName: identity.app_identifier,
    app: { security: { csp: tauri.app.security.csp.replaceAll(community.ui_scheme, identity.ui_scheme) } },
    plugins,
  };
}

export function prepareTauriConfig(env = process.env, output = join(root, "target", "desktop-identity")) {
  const identity = resolveAppIdentity(env);
  const config = overlay(identity);
  const custom = identity.app_identifier !== community.app_identifier;
  if (!config && identity.runtime_root_env === community.runtime_root_env) return [];
  const dir = writeWindowsScripts(identity, output);
  if (!config) return [];
  if (custom) {
    config.bundle = { windows: { nsis: { installerHooks: join(dir, "hooks.nsh") } } };
  }
  const path = join(dir, "tauri.identity.json");
  writeFileSync(path, JSON.stringify(config, null, 2));
  return ["--config", path];
}

function writeWindowsScripts(identity, output = join(root, "target", "desktop-identity")) {
  const dir = join(output, digest(JSON.stringify(identity)));
  mkdirSync(dir, { recursive: true });
  for (const [file, contents] of Object.entries(renderWindowsScripts(identity))) {
    writeFileSync(join(dir, file), contents);
  }
  return dir;
}

// The bundler runs outside Cargo. An incomplete or stale --config would
// embed the wrong process helper even if the Rust binary had the right ID.
export function cargoIdentity(env = process.env) {
  const identity = resolveAppIdentity(env);
  const required = overlay(identity);
  if (!required) return { identity };
  const supplied = JSON.parse(env.TAURI_CONFIG || "{}");
  if (!env.TAURI_ENV_PLATFORM && !env.TAURI_CONFIG) {
    return { identity, config: required }; // direct cargo build
  }
  check(supplied.plugins?.updater?.pubkey === identity.updater_pubkey, "updater pubkey in --config");
  if (required.identifier) {
    const path = supplied.bundle?.windows?.nsis?.installerHooks;
    check(supplied.identifier === required.identifier && supplied.productName === required.productName &&
      supplied.mainBinaryName === required.mainBinaryName && supplied.app?.security?.csp === required.app.security.csp &&
      path, "use pnpm tauri:build or the generated --config for custom bundles");
    const expected = renderWindowsScripts(identity);
    check(readFileSync(path, "utf8") === expected["hooks.nsh"] &&
      readFileSync(join(dirname(path), "install-process.ps1"), "utf8") === expected["install-process.ps1"],
    "installer hooks in --config");
  }
  return { identity, config: supplied };
}

if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "--windows-launcher") {
    console.log(join(writeWindowsScripts(resolveAppIdentity()), "windows-hot-update-launch.ps1"));
  } else if (process.argv[2] === "--cargo") {
    process.stdout.write(JSON.stringify(cargoIdentity()));
  } else {
    console.log(prepareTauriConfig().join(" "));
  }
}
