import assert from "node:assert/strict";
import test from "node:test";
import { createPublicKey } from "node:crypto";
import { community, resolveAppIdentity, webIdentity } from "./app-identity.mjs";
import { devRuntimeRoot, runtimeRootEnv } from "./dev-runtime-root.mjs";

const example = { HERMES_DESKTOP_APP_IDENTIFIER: "org.example.reader" };
const sources = ["site_base_url", "shell_update_endpoint", "release_manifest_url", "runtime_base_url", "ui_base_url",
  "download_url", "control_hosts", "download_hosts", "update_repository", "updater_pubkey",
  "runtime_public_key_pem", "runtime_legacy_public_key_pem", "ui_public_key_pem", "remote_config_public_key_pem",
  "model_catalog_url", "skills_registry_url", "skills_registry_root_key"];

test("runtime defaults pin two distinct Ed25519 keys and overrides replace the full set", () => {
  const { runtime_public_key_pem: primary, runtime_legacy_public_key_pem: legacy } = resolveAppIdentity({});
  const keys = [primary, legacy].map((pem) => createPublicKey(pem));
  for (const key of keys) assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(keys[0].equals(keys[1]), false);
  for (const name of ["HERMES_DESKTOP_RUNTIME_PUBLIC_KEY_PEM", "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT"]) {
    const app = resolveAppIdentity({ [name]: "only-my-key" });
    assert.equal(app.runtime_public_key_pem, "only-my-key");
    assert.equal(app.runtime_legacy_public_key_pem, "");
  }
  assert.equal(resolveAppIdentity({ HERMES_DESKTOP_RUNTIME_LEGACY_PUBLIC_KEY_PEM: "custom" }).runtime_public_key_pem, "");
});

test("only official community builds keep the model catalog and both registry pins", () => {
  const pins = {
    model_catalog_url: "https://hermes-hub.wanderminds.cn/config/v1/model-catalog.json",
    skills_registry_url: "https://hermes-hub.wanderminds.cn",
    skills_registry_root_key: "QesTTLLbNJwo/dyrhtS6d8m7gbRl7nBPIwIWyLn8aPU=",
  };
  const overrides = {};
  for (const [name, value] of Object.entries(pins)) {
    assert.equal(resolveAppIdentity({})[name], value);
    overrides["HERMES_DESKTOP_" + name.toUpperCase()] = value;
  }
  for (const isolated of [
    example,
    { HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS: "1" },
    { HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS: " TRUE " },
    { HERMES_DESKTOP_SITE_BASE_URL: "https://enterprise.example.test" },
    { HERMES_DESKTOP_UI_BASE_URL: "https://enterprise.example.test/ui" },
    { HERMES_DESKTOP_MODEL_CATALOG_URL: "https://catalog.example.test" },
    { HERMES_DESKTOP_SKILLS_REGISTRY_URL: "https://skills.example.test" },
    { HERMES_DESKTOP_SKILLS_REGISTRY_ROOT_KEY: "other" },
  ]) {
    const env = { ...overrides, ...isolated };
    const identity = resolveAppIdentity(env);
    for (const field of [...Object.keys(pins), "remote_config_public_key_pem"]) {
      assert.equal(identity[field], "", field);
    }
    const renderer = webIdentity(identity, env);
    assert.equal(renderer.communityFeaturesEnabled, false);
    assert.doesNotMatch(JSON.stringify({ identity, renderer }), /wanderminds|QesTTLLb/i);
  }
});

test("one identifier isolates every OS namespace, including dev and inherited overrides", () => {
  assert.deepEqual(resolveAppIdentity({}), community);
  assert.equal(runtimeRootEnv({ HERMES_DESKTOP_RUNTIME_ROOT_ENV: "" }), community.runtime_root_env);
  const app = resolveAppIdentity(example);
  const next = resolveAppIdentity({ HERMES_DESKTOP_APP_IDENTIFIER: "org.example.other" });
  for (const key of Object.keys(community).filter((key) => !sources.includes(key))) {
    assert.notEqual(app[key], community[key], key);
    assert.notEqual(app[key], next[key], key);
  }
  assert.notEqual(devRuntimeRoot(example), devRuntimeRoot({}));
  assert.equal(devRuntimeRoot({ ...example, HERMES_DESKTOP_RUNTIME_ROOT: "other" }), devRuntimeRoot(example));
  assert.equal(app.app_identifier, "org.example.reader");
  assert.equal(app.autostart_label, "org.example.reader.autostart");
  assert.equal(app.toolbar_id, "org.example.reader.titlebar");
  assert.equal(app.keyring_service_prefix, "org.example.reader");
  assert.equal(app.runtime_dir_name, "org.example.reader");
  for (const field of sources) assert.equal(app[field], "", field);
});

test("partial or legacy host overrides cannot reactivate an unrelated channel", () => {
  for (const [name, field] of [
    ["HERMES_DESKTOP_RELEASE_MANIFEST_URL", "release_manifest_url"],
    ["HERMES_RUNTIME_UPDATE_BASE_URL_DEFAULT", "runtime_base_url"],
    ["HERMES_UI_UPDATE_BASE_URL_DEFAULT", "ui_base_url"],
    ["HERMES_BAKED_SHELL_UPDATE_ENDPOINT", "shell_update_endpoint"],
  ]) {
    const endpoint = "https://updates.example.test/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}";
    for (const input of [{}, example]) {
      const app = resolveAppIdentity({ ...input, [name]: endpoint });
      assert.equal(app[field], endpoint);
      for (const key of sources) {
        assert.doesNotMatch(app[key], /hermesagent\.org\.cn|wanderminds|Eynzof/i);
        if (key !== field && key !== "control_hosts") assert.equal(app[key], "");
      }
    }
  }
  const staging = community.shell_update_endpoint.replace("hot-update.", "hot-update-staging.");
  assert.equal(resolveAppIdentity({ HERMES_BAKED_SHELL_UPDATE_ENDPOINT: staging }).ui_base_url, community.ui_base_url);
});

test("the renderer sends no implicit requests to the Community distribution host", () => {
  const standard = webIdentity(community, {});
  assert.equal(standard.aboutUrl, "https://desktop.hermesagent.org.cn/config/about.json");
  assert.equal(standard.changelogUrl, "https://desktop.hermesagent.org.cn/config/changelog.json");
  assert.equal(standard.providerCatalogUrl, "https://desktop.hermesagent.org.cn/api/provider-catalog.json");
  assert.equal(standard.communityFeedUrl, "https://hermesagent.org.cn/api/community.json");
  assert.equal(standard.telemetryUrl, "https://hermes-hub.wanderminds.cn/api/v1/telemetry");
  assert.equal(standard.remoteConfigManifestUrl, "https://hermes-hub.wanderminds.cn/config/v1/manifest.json");
  assert.deepEqual(standard.remoteConfigManifestFallbackUrls, [
    "https://desktop.hermesagent.org.cn/config/v1/manifest.json",
  ]);
  assert.equal(
    standard.remoteConfigCanaryManifestUrl,
    "https://hermes-hub.wanderminds.cn/config/v1/manifest.canary.json",
  );
  assert.deepEqual(standard.remoteConfigCanaryManifestFallbackUrls, [
    "https://desktop.hermesagent.org.cn/config/v1/manifest.canary.json",
  ]);
  assert.equal(standard.communityFeaturesEnabled, true);
  for (const env of [
    example,
    { HERMES_DESKTOP_UI_BASE_URL: "https://cdn.example.test/ui" },
    { HERMES_DESKTOP_SITE_BASE_URL: "https://enterprise.example.test" },
  ]) {
    const web = webIdentity(resolveAppIdentity(env), {});
    assert.doesNotMatch(JSON.stringify(web), /hermesagent\.org\.cn|wanderminds/i);
    assert.equal(web.communityFeedUrl, "");
    assert.equal(web.telemetryUrl, "");
    assert.equal(web.remoteConfigManifestUrl, "");
    assert.deepEqual(web.remoteConfigManifestFallbackUrls, []);
    assert.equal(web.remoteConfigCanaryManifestUrl, "");
    assert.deepEqual(web.remoteConfigCanaryManifestFallbackUrls, []);
    assert.equal(web.communityFeaturesEnabled, false);
  }
  const site = webIdentity(resolveAppIdentity({ ...example, HERMES_DESKTOP_SITE_BASE_URL: "https://example.test/" }), {});
  assert.doesNotMatch(JSON.stringify(site), /hermesagent\.org\.cn|wanderminds/i);
  assert.equal(site.changelogUrl, "https://example.test/config/changelog.json");
  assert.equal(site.communityFeedUrl, "");
  assert.equal(site.telemetryUrl, "");
  assert.equal(site.remoteConfigManifestUrl, "");
  assert.deepEqual(site.remoteConfigManifestFallbackUrls, []);
  assert.equal(site.remoteConfigCanaryManifestUrl, "");
  assert.deepEqual(site.remoteConfigCanaryManifestFallbackUrls, []);
  assert.equal(site.communityFeaturesEnabled, false);

  // Pure build flag disables community features, ALL community URLs, and Rust remote-config key
  // using the same unified isolation predicate across Rust and Vite (P1-6).
  const pureEnv = {
    HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS: "1",
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  };
  const pureIdentity = resolveAppIdentity(pureEnv);
  assert.equal(pureIdentity.remote_config_public_key_pem, "");
  const pure = webIdentity(pureIdentity, pureEnv);
  assert.equal(pure.communityFeaturesEnabled, false);
  assert.equal(pure.remoteConfigManifestUrl, "");
  assert.deepEqual(pure.remoteConfigManifestFallbackUrls, []);
  assert.equal(pure.remoteConfigCanaryManifestUrl, "");
  assert.deepEqual(pure.remoteConfigCanaryManifestFallbackUrls, []);
  assert.equal(pure.communityFeedUrl, "");
  assert.equal(pure.aboutUrl, "");
  assert.equal(pure.changelogUrl, "");
  assert.equal(pure.providerCatalogUrl, "");
  assert.equal(pure.telemetryUrl, "");
  assert.doesNotMatch(JSON.stringify(pure), /wanderminds/i);

  // Non-official ui_base_url isolates BOTH Rust remote_config_public_key_pem AND Vite community URLs
  // even when site_base_url and explicit public key PEM are provided (R2 P1-2).
  const mixedUiEnv = {
    HERMES_DESKTOP_SITE_BASE_URL: community.site_base_url,
    HERMES_DESKTOP_UI_BASE_URL: "https://cdn.example.test/ui",
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  };
  const mixedUiIdentity = resolveAppIdentity(mixedUiEnv);
  assert.equal(mixedUiIdentity.remote_config_public_key_pem, "");
  const mixedUiWeb = webIdentity(mixedUiIdentity, mixedUiEnv);
  assert.equal(mixedUiWeb.communityFeaturesEnabled, false);
  assert.equal(mixedUiWeb.remoteConfigManifestUrl, "");
  assert.deepEqual(mixedUiWeb.remoteConfigManifestFallbackUrls, []);
  assert.equal(mixedUiWeb.remoteConfigCanaryManifestUrl, "");
  assert.deepEqual(mixedUiWeb.remoteConfigCanaryManifestFallbackUrls, []);
  assert.equal(mixedUiWeb.telemetryUrl, "");
  assert.doesNotMatch(JSON.stringify(mixedUiWeb), /hermesagent\.org\.cn|wanderminds/i);

  // Non-official runtime_base_url isolates BOTH Rust remote_config_public_key_pem AND Vite community URLs
  // even when official site_base_url and ui_base_url are explicitly passed (R2 P1-2).
  const mixedRuntimeEnv = {
    HERMES_DESKTOP_RUNTIME_BASE_URL: "https://cdn.example.test/runtime",
    HERMES_DESKTOP_SITE_BASE_URL: community.site_base_url,
    HERMES_DESKTOP_UI_BASE_URL: community.ui_base_url,
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  };
  const mixedRuntimeIdentity = resolveAppIdentity(mixedRuntimeEnv);
  assert.equal(mixedRuntimeIdentity.remote_config_public_key_pem, "");
  const mixedRuntimeWeb = webIdentity(mixedRuntimeIdentity, mixedRuntimeEnv);
  assert.equal(mixedRuntimeWeb.communityFeaturesEnabled, false);
  assert.equal(mixedRuntimeWeb.remoteConfigManifestUrl, "");
  assert.deepEqual(mixedRuntimeWeb.remoteConfigManifestFallbackUrls, []);
  assert.equal(mixedRuntimeWeb.remoteConfigCanaryManifestUrl, "");
  assert.deepEqual(mixedRuntimeWeb.remoteConfigCanaryManifestFallbackUrls, []);
  assert.equal(mixedRuntimeWeb.telemetryUrl, "");
  assert.doesNotMatch(JSON.stringify(mixedRuntimeWeb), /hermesagent\.org\.cn|wanderminds/i);

  // Official build preserves an explicitly provided remote_config_public_key_pem.
  const officialWithKey = resolveAppIdentity({
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  });
  assert.equal(
    officialWithKey.remote_config_public_key_pem,
    "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  );
  assert.equal(webIdentity(officialWithKey, {}).communityFeaturesEnabled, true);

  // Uppercase official URL host/scheme normalizes cleanly (R3 P2-4 parity with build.rs).
  const upperOfficialEnv = {
    HERMES_DESKTOP_SITE_BASE_URL: "HTTPS://DESKTOP.HERMESAGENT.ORG.CN/",
    HERMES_DESKTOP_UI_BASE_URL: "https://DESKTOP.HERMESAGENT.ORG.CN/ui",
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  };
  const upperOfficial = resolveAppIdentity(upperOfficialEnv);
  assert.equal(
    upperOfficial.remote_config_public_key_pem,
    "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  );
  const upperWeb = webIdentity(upperOfficial, upperOfficialEnv);
  assert.equal(upperWeb.communityFeaturesEnabled, true);
  assert.equal(upperWeb.aboutUrl, "https://desktop.hermesagent.org.cn/config/about.json");
  assert.equal(upperWeb.remoteConfigManifestUrl, "https://hermes-hub.wanderminds.cn/config/v1/manifest.json");
  assert.deepEqual(upperWeb.remoteConfigManifestFallbackUrls, [
    "https://desktop.hermesagent.org.cn/config/v1/manifest.json",
  ]);
  assert.equal(
    upperWeb.remoteConfigCanaryManifestUrl,
    "https://hermes-hub.wanderminds.cn/config/v1/manifest.canary.json",
  );
  assert.deepEqual(upperWeb.remoteConfigCanaryManifestFallbackUrls, [
    "https://desktop.hermesagent.org.cn/config/v1/manifest.canary.json",
  ]);
});

test("explicit build choices reach their own channels and OS integrations", () => {
  const app = resolveAppIdentity({
    ...example,
    HERMES_DESKTOP_WINDOWS_MUTEX_PREFIX: "ReaderApp",
    HERMES_DESKTOP_KEYRING_SERVICE_PREFIX: "org.example.credentials",
    HERMES_DESKTOP_AUTOSTART_LABEL: "org.example.start",
    HERMES_DESKTOP_TOOLBAR_ID: "org.example.toolbar",
    HERMES_DESKTOP_RELEASE_MANIFEST_URL: "https://cdn.example.test/latest.json",
    HERMES_DESKTOP_RUNTIME_BASE_URL: "https://cdn.example.test/kernel",
    HERMES_DESKTOP_UI_BASE_URL: "https://cdn.example.test/web",
    HERMES_DESKTOP_SHELL_UPDATE_ENDPOINT: "https://control.example.test/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}",
    HERMES_DESKTOP_DOWNLOAD_HOSTS: "cdn.example.test",
    HERMES_DESKTOP_UPDATE_REPOSITORY: "example/reader",
    HERMES_DESKTOP_UPDATER_PUBKEY: "test-key",
    HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT: "test-runtime-key",
    HERMES_UI_UPDATE_PUBLIC_KEY_PEM_DEFAULT: "test-ui-key",
    HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM: "test-remote-config-key",
  });
  assert.equal(app.windows_mutex_prefix, "ReaderApp");
  assert.equal(app.keyring_service_prefix, "org.example.credentials");
  assert.equal(app.autostart_label, "org.example.start");
  assert.equal(app.toolbar_id, "org.example.toolbar");
  assert.equal(app.release_manifest_url, "https://cdn.example.test/latest.json");
  assert.equal(app.runtime_base_url, "https://cdn.example.test/kernel");
  assert.equal(app.ui_base_url, "https://cdn.example.test/web");
  assert.equal(app.control_hosts, "control.example.test");
  assert.equal(app.download_hosts, "cdn.example.test");
  assert.equal(app.update_repository, "example/reader");
  assert.equal(app.updater_pubkey, "test-key");
  assert.equal(app.runtime_public_key_pem, "test-runtime-key");
  assert.equal(app.ui_public_key_pem, "test-ui-key");
  // Custom app_identifier is isolated from community remote-config: key is forcibly cleared
  // to stay aligned with Vite `communityFeaturesEnabled: false` & empty manifest URLs (R2 P1-2).
  assert.equal(app.remote_config_public_key_pem, "");
});

test("reject colliding names and unsafe path, scheme and script substitutions", () => {
  for (const [key, value] of [
    ["PRODUCT_NAME", community.product_name.toLowerCase()],
    ["RUNTIME_DIR_NAME", community.runtime_dir_name.toUpperCase()],
    ["RUNTIME_ROOT_ENV", community.runtime_root_env],
    ["RUNTIME_ROOT_ENV", "ROOT; exit"],
    ["INSTALL_DATA_DIR", "data"],
    ["RUNTIME_DIR_NAME", "..\\other"],
    ["WINDOWS_RUN_VALUE", "entry\" $0"],
    ["UI_SCHEME", "https"],
    ["UI_SCHEME", "blob"],
    ["UI_SCHEME", "about"],
    ["UI_SCHEME", "ws"],
    ["UI_SCHEME", "wss"],
    ["UI_SCHEME", "vbscript"],
    ["UI_SCHEME", "ftp"],
    ["UI_SCHEME", "mailto"],
    ["UI_SCHEME", "app; script-src"],
    ["UI_BASE_URL", "http://example.test"],
    ["UI_BASE_URL", "https://example.test/\u0000bad"],
    ["SITE_BASE_URL", "https://example.test/\u2028bad"],
    ["WINDOW_TITLE", "Bad\u0000Title"],
    ["WINDOW_TITLE", "Bad\u2028Title"],
    ["UPDATER_PUBKEY", "line1\nline2"],
    ["UPDATER_PUBKEY", "key\u0000bad"],
    ["RUNTIME_PUBLIC_KEY_PEM", "-----BEGIN PUBLIC KEY-----\r\nAAAA\r\n-----END PUBLIC KEY-----"],
    ["RUNTIME_LEGACY_PUBLIC_KEY_PEM", "-----BEGIN PUBLIC KEY-----\u0000\n-----END PUBLIC KEY-----"],
    ["UI_PUBLIC_KEY_PEM", "-----BEGIN PUBLIC KEY-----\u0000\n-----END PUBLIC KEY-----"],
    ["REMOTE_CONFIG_PUBLIC_KEY_PEM", "-----BEGIN PUBLIC KEY-----\u0000\n-----END PUBLIC KEY-----"],
    ["UPDATE_REPOSITORY", "../.."],
    ["UPDATE_REPOSITORY", "./repo"],
    ["UPDATE_REPOSITORY", "org/.."],
    ["SHELL_UPDATE_ENDPOINT", "https://user:pass@example.test/check"],
  ]) {
    assert.throws(() => resolveAppIdentity({ ...example, ["HERMES_DESKTOP_" + key]: value }), /Invalid desktop identity/);
  }
});
