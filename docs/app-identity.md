# Desktop build identity

The default build keeps the existing bundle ID, upgrade paths and update keys.
`src/identity/defaults.json` holds the public defaults. `build.rs` compiles the
selected values into `APP_IDENTITY`. Custom builds use the same Node resolver
as Vite and the installer. The installed shell never reads build settings at
launch.

## Build a separate installation

This example starts the normal pnpm build with a unique lowercase bundle ID.

```sh
export HERMES_DESKTOP_APP_IDENTIFIER=org.example.reader
export HERMES_DESKTOP_PRODUCT_NAME="Example Reader"
pnpm tauri:build
```

An ID alone derives distinct names for installed and portable data, the runtime
override variable, single-instance mutex, login entries, toolbar, UI protocol
and credential service. Keep the ID and product name stable across upgrades.
NSIS uses the product name for its default folder and uninstall registry key.
Use separate installation directories. Keep the same build settings when
building or updating the renderer separately.

Each JSON field can be set with `HERMES_DESKTOP_` plus its uppercase name.
For example, `HERMES_DESKTOP_RUNTIME_DIR_NAME` controls the directory under
the OS data directory. `HERMES_DESKTOP_RUNTIME_ROOT_ENV` names the one launch
variable that can redirect the whole runtime tree. Always point different
installations at distinct trees. The dev launcher uses the same rules.

The pnpm commands pass a generated `--config` to Tauri for custom builds.
For a direct Tauri invocation, run `node scripts/app-identity.mjs` and use
the printed config path with the same environment. The rendered installer
hooks and PowerShell helpers sit next to that config under
`target/desktop-identity/`. The checkout hot-update launcher also selects
the matching runtime key. Community uses the original NSIS inputs directly.

Core and the installer derive Windows control pipes from the canonical
gateway home. The lifecycle lock stays under the per-runtime host directory.
**Keep IM credential locks shared across editions and the CLI.** Two gateways
must not consume the same bot token. Do not assign a different
`HERMES_GATEWAY_LOCK_DIR` to each build.

## Update sources

Changing the bundle ID or selecting a separate update host clears unspecified
channels, verification keys, download hosts and the GitHub fallback. Supply
the sources needed by the build. Only public verification keys belong here.

| Channel | Settings after `HERMES_DESKTOP_` |
| --- | --- |
| Manual update notice | `RELEASE_MANIFEST_URL` and `DOWNLOAD_URL` |
| Shell | `SHELL_UPDATE_ENDPOINT`, `UPDATER_PUBKEY`, `DOWNLOAD_HOSTS` and `UPDATE_REPOSITORY` |
| Runtime | `RUNTIME_BASE_URL` and `RUNTIME_PUBLIC_KEY_PEM` |
| UI | `UI_BASE_URL` and `UI_PUBLIC_KEY_PEM` |
| Changelog, about and provider catalog | `SITE_BASE_URL` |

The shell uses the existing HTTPS `/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}`
template. `CONTROL_HOSTS` defaults to the configured endpoint host. Host lists
contain comma-separated hostnames. `UPDATE_REPOSITORY` is an owner/repository
pair. The existing baked endpoint and runtime/UI `*_DEFAULT` settings remain
supported. Runtime configuration still takes precedence for the channels
that support it. Changing the site never redirects usage reports. A separate
build must explicitly configure `VITE_HERMES_TELEMETRY_URL` to enable reporting.
