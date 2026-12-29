import { ownerKey } from "@hermes/gateway-client";

/** Keep session handles on the backend that issued them. Tokens may rotate. */
export function sessionStorageKey(key: string): string {
  const config = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  const mode = config?.connectionMode ?? "managed";
  // Preserve existing managed-session state and its per-profile native store.
  const scoped = config?.principal ? JSON.stringify([config.principal, key]) : key;
  if (mode === "managed") return scoped;
  const target = config?.dashboardApiBaseUrl ?? config?.apiBaseUrl ?? config?.gatewayUrl;
  const address = target ? new URL(target) : undefined;
  const identity = address
    ? `${address.origin}${address.pathname.replace(/\/+$/, "")}`
    : "unknown";
  return `${scoped}::${mode}:${encodeURIComponent(identity)}`;
}

/** Core gateway/owner_identity.py maps interactive logins to the host owner.
 * Private control grants are a separate principal. Never persist a bearer token. */
export function gatewayAuthority() {
  const config = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const webapp = typeof window !== "undefined" && window.__HERMES_UI_SURFACE__ === "webapp";
  const backend_id = webapp
    ? new URL(window.location.href).origin + (window.__HERMES_BASE_PATH__ ?? "")
    : sessionStorageKey("desktop");
  return { backend_id, principal: config?.principal ?? (webapp || config?.connectionMode === "remote" ? "host-owner" : "local") };
}

export function sessionOwnerKey(profile_id: string, session_id: string) {
  return ownerKey({ ...gatewayAuthority(), profile_id, session_id });
}
