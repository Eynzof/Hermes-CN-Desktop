import type { RemoteConfigExtensionsManifest, RemoteConfigManifest, RemoteConfigManifestModule } from "@hermes/protocol";
import type { VerifyRemoteConfigManifestInput } from "@/lib/runtime";

export type ManifestVerificationDecision =
  | { action: "accept"; verified: true; configured: true }
  | { action: "accept"; verified: false; configured: false; reason?: string }
  | { action: "reject"; verified: false; configured: boolean; reason: string };

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function decodeStrictUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

function bytesToLowerHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Computes lowercase hex SHA-256 over raw wire bytes via WebCrypto `crypto.subtle`.
 */
export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto is unavailable");
  }
  // Copy into a standalone ArrayBuffer so Uint8Array slices/SharedArrayBuffer views
  // always satisfy BufferSource strictly across WebView and jsdom/Node runtimes.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy.buffer);
  return bytesToLowerHex(new Uint8Array(digest));
}

/**
 * Verifies exact raw wire byte length and SHA-256 of a module payload BEFORE UTF-8 decoding
 * or `JSON.parse`. When Rust also provided `rawSha256Hint`, verifies agreement too.
 */
export async function verifyModuleRawBytes(
  rawBytes: Uint8Array,
  expected: Pick<RemoteConfigManifestModule, "sha256" | "bytes">,
  rawSha256Hint?: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (rawBytes.byteLength !== expected.bytes) {
    return {
      ok: false,
      reason: `byte length mismatch: expected ${expected.bytes}, got ${rawBytes.byteLength}`,
    };
  }
  if (rawSha256Hint && rawSha256Hint.toLowerCase() !== expected.sha256) {
    return {
      ok: false,
      reason: `native sha256 mismatch: expected ${expected.sha256}, got ${rawSha256Hint}`,
    };
  }
  const actualSha = await sha256HexBytes(rawBytes);
  if (actualSha !== expected.sha256) {
    return {
      ok: false,
      reason: `sha256 mismatch: expected ${expected.sha256}, got ${actualSha}`,
    };
  }
  return { ok: true };
}

function toRustVerifyInput(
  manifest: RemoteConfigManifest | RemoteConfigExtensionsManifest,
): VerifyRemoteConfigManifestInput {
  const modules: VerifyRemoteConfigManifestInput["modules"] = {};
  for (const [name, mod] of Object.entries(manifest.modules)) {
    modules[name] = {
      version: mod.version,
      sha256: mod.sha256,
      bytes: mod.bytes,
    };
  }
  return {
    schemaVersion: manifest.schemaVersion,
    channel: manifest.channel,
    revision: manifest.revision,
    publishedAt: manifest.publishedAt,
    modules,
    ...(manifest.signature ? { signature: manifest.signature } : {}),
  };
}

/** Extensions have no unsigned fallback, including on offline hydration. */
export async function verifyExtensionsManifestWithRust(
  manifest: RemoteConfigExtensionsManifest,
): Promise<boolean> {
  try {
    const result = await window.hermesDesktop?.verifyRemoteConfigExtensionsManifest?.(
      toRustVerifyInput(manifest),
    );
    return result?.configured === true && result.verified === true;
  } catch {
    return false;
  }
}

/**
 * Calls Rust `verify_remote_config_manifest` (ed25519_dalek strict verification).
 *
 * Fail-closed security invariants (NEVER fail open!):
 * - Missing verification bridge or IPC error -> REJECT the entire manifest (both signed & unsigned).
 * - Public key configured (`configured === true`):
 *   - Valid signature present -> accept with `verified: true` (Tier 1 + Tier 2 enabled).
 *   - Missing or invalid signature -> REJECT the entire manifest (anti-downgrade!).
 * - No public key baked yet (`configured === false`):
 *   - If manifest carries a `signature` field -> REJECT (cannot verify a signed manifest without a key!).
 *   - ONLY when manifest has NO `signature` field AND verifier explicitly confirmed `configured === false`
 *     -> accept for Tier 2 degradation only (`verified: false`; Tier 1 fails closed).
 */
export async function verifyManifestWithRust(
  manifest: RemoteConfigManifest,
): Promise<ManifestVerificationDecision> {
  const hasSignature = manifest.signature !== undefined;
  const verifier =
    typeof window !== "undefined" ? window.hermesDesktop?.verifyRemoteConfigManifest : undefined;

  if (typeof verifier !== "function") {
    return {
      action: "reject",
      verified: false,
      configured: false,
      reason: "bridge_unavailable",
    };
  }

  try {
    const result = await verifier(toRustVerifyInput(manifest));
    if (!result || typeof result.configured !== "boolean" || typeof result.verified !== "boolean") {
      return {
        action: "reject",
        verified: false,
        configured: true,
        reason: "invalid_verifier_response",
      };
    }

    if (!result.configured) {
      if (result.verified) {
        return {
          action: "reject",
          verified: false,
          configured: false,
          reason: "invalid_verifier_response",
        };
      }
      if (hasSignature) {
        return {
          action: "reject",
          verified: false,
          configured: false,
          reason: result.reason ?? "signature_present_but_key_unconfigured",
        };
      }
      return {
        action: "accept",
        verified: false,
        configured: false,
        reason: result.reason,
      };
    }

    if (result.verified && hasSignature) {
      return {
        action: "accept",
        verified: true,
        configured: true,
      };
    }

    return {
      action: "reject",
      verified: false,
      configured: true,
      reason: result.reason ?? (hasSignature ? "invalid_signature" : "missing_signature"),
    };
  } catch (error) {
    return {
      action: "reject",
      verified: false,
      configured: true,
      reason: error instanceof Error ? error.message : "verification_error",
    };
  }
}
