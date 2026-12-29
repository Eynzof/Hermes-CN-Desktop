import type { RemoteConfigManifest, RemoteConfigManifestModule } from "@hermes/protocol";
import type { VerifyRemoteConfigManifestInput } from "@/lib/runtime";

export type ManifestVerificationDecision =
  | { action: "accept"; verified: true; configured: true }
  | { action: "accept"; verified: false; configured: false; reason?: string }
  | { action: "reject"; verified: false; configured: true; reason: string };

function bytesToLowerHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Computes lowercase hex SHA-256 over raw UTF-8 bytes via WebCrypto `crypto.subtle`.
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
 * Verifies exact byte length and SHA-256 of a fetched module payload BEFORE JSON.parse.
 */
export async function verifyModuleRawBytes(
  rawBytes: Uint8Array,
  expected: Pick<RemoteConfigManifestModule, "sha256" | "bytes">,
): Promise<{ ok: boolean; reason?: string }> {
  if (rawBytes.byteLength !== expected.bytes) {
    return {
      ok: false,
      reason: `byte length mismatch: expected ${expected.bytes}, got ${rawBytes.byteLength}`,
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

function toRustVerifyInput(manifest: RemoteConfigManifest): VerifyRemoteConfigManifestInput {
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

/**
 * Calls Rust `verify_remote_config_manifest` (ed25519_dalek strict verification).
 *
 * Security invariants:
 * - When a public key IS baked (`configured === true`):
 *   - Valid signature -> accept with `verified: true` (Tier 1 + Tier 2 enabled).
 *   - Missing or invalid signature -> REJECT the entire manifest (anti-downgrade!).
 * - When no public key is baked yet (`configured === false`) or bridge unavailable:
 *   - Accept for Tier 2 only with `verified: false` (Tier 1 actions fail closed!).
 */
export async function verifyManifestWithRust(
  manifest: RemoteConfigManifest,
): Promise<ManifestVerificationDecision> {
  const verifier =
    typeof window !== "undefined" ? window.hermesDesktop?.verifyRemoteConfigManifest : undefined;

  if (typeof verifier !== "function") {
    return {
      action: "accept",
      verified: false,
      configured: false,
      reason: "bridge_unavailable",
    };
  }

  try {
    const result = await verifier(toRustVerifyInput(manifest));
    if (!result.configured) {
      return {
        action: "accept",
        verified: false,
        configured: false,
        reason: result.reason,
      };
    }
    if (result.verified) {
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
      reason: result.reason ?? "invalid_signature",
    };
  } catch (error) {
    // If verification threw unexpectedly while signature is present, fail closed
    // by rejecting the manifest rather than silently downgrading.
    if (manifest.signature) {
      return {
        action: "reject",
        verified: false,
        configured: true,
        reason: error instanceof Error ? error.message : "verification_error",
      };
    }
    return {
      action: "accept",
      verified: false,
      configured: false,
      reason: error instanceof Error ? error.message : "verification_error",
    };
  }
}
