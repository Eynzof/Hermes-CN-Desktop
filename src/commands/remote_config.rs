//! Ed25519 verification for unified remote configuration manifests (`/config/v1/manifest.json`).
//!
//! Canonical signing payload format (byte-for-byte parity with Landing
//! `scripts/remote-config-sign.mjs`):
//!
//! ```text
//! hermes-remote-config-v1
//! <schemaVersion>
//! <channel>
//! <revision>
//! <publishedAt>
//! about:<version>:<sha256>:<bytes>
//! announcements:<version>:<sha256>:<bytes>
//! changelog:<version>:<sha256>:<bytes>
//! community:<version>:<sha256>:<bytes>
//! providers:<version>:<sha256>:<bytes>
//! recommendations:<version>:<sha256>:<bytes>
//! ```
//!
//! Module names are strictly ASCII-sorted, lines are `\n`-joined UTF-8 bytes,
//! with NO trailing newline.

use std::collections::BTreeMap;

use base64::Engine;
use ed25519_dalek::{pkcs8::DecodePublicKey as _, VerifyingKey};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::identity::APP_IDENTITY;
use crate::process::runtime::verify_payload_signature;

pub const CANONICAL_HEADER: &str = "hermes-remote-config-v1";
pub const REQUIRED_MODULES: [&str; 6] = [
    "about",
    "announcements",
    "changelog",
    "community",
    "providers",
    "recommendations",
];

const PEM_BEGIN_MARKER: &str = "-----BEGIN PUBLIC KEY-----";
const PEM_END_MARKER: &str = "-----END PUBLIC KEY-----";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConfigManifestModuleInput {
    pub version: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConfigSignatureInput {
    pub algorithm: String,
    pub key_id: String,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyRemoteConfigManifestInput {
    pub schema_version: u32,
    pub channel: String,
    pub revision: String,
    pub published_at: String,
    pub modules: BTreeMap<String, RemoteConfigManifestModuleInput>,
    #[serde(default)]
    pub signature: Option<RemoteConfigSignatureInput>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerifyRemoteConfigManifestResult {
    pub verified: bool,
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

fn validate_single_line_token<'a>(
    value: &'a str,
    label: &str,
    forbid_colon: bool,
) -> Result<&'a str, String> {
    if value.is_empty() {
        return Err(format!("canonical field {label} must be non-empty"));
    }
    if value.contains('\n') || value.contains('\r') {
        return Err(format!("canonical field {label} must not contain newlines"));
    }
    if forbid_colon && value.contains(':') {
        return Err(format!("canonical field {label} must not contain ':'"));
    }
    Ok(value)
}

fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_valid_key_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Builds the exact UTF-8 canonical payload bytes matching Landing
/// `scripts/remote-config-sign.mjs` (ASCII-sorted module names, `\n`-joined,
/// NO trailing newline).
pub fn build_canonical_manifest_payload(
    input: &VerifyRemoteConfigManifestInput,
) -> Result<Vec<u8>, String> {
    if input.schema_version < 1 {
        return Err("schemaVersion must be >= 1".to_string());
    }

    let channel = validate_single_line_token(&input.channel, "channel", false)?;
    let revision = validate_single_line_token(&input.revision, "revision", false)?;
    let published_at = validate_single_line_token(&input.published_at, "publishedAt", false)?;

    if input.modules.len() != REQUIRED_MODULES.len()
        || !REQUIRED_MODULES
            .iter()
            .all(|name| input.modules.contains_key(*name))
    {
        return Err(format!(
            "manifest modules must contain exact set [{}]",
            REQUIRED_MODULES.join(", ")
        ));
    }

    let mut lines = Vec::with_capacity(5 + REQUIRED_MODULES.len());
    lines.push(CANONICAL_HEADER.to_string());
    lines.push(input.schema_version.to_string());
    lines.push(channel.to_string());
    lines.push(revision.to_string());
    lines.push(published_at.to_string());

    for name in REQUIRED_MODULES {
        let entry = input
            .modules
            .get(name)
            .ok_or_else(|| format!("missing module {name}"))?;
        let version = validate_single_line_token(&entry.version, "module.version", true)?;
        let sha256 = validate_single_line_token(&entry.sha256, "module.sha256", true)?;
        if !is_valid_sha256_hex(sha256) {
            return Err(format!("module {name} has invalid sha256"));
        }
        lines.push(format!("{name}:{version}:{sha256}:{}", entry.bytes));
    }

    Ok(lines.join("\n").into_bytes())
}

/// The extension manifest signs the whole map, including names unknown to this
/// release. BTreeMap iteration is ASCII order for the restricted key alphabet.
pub fn build_canonical_extensions_manifest_payload(
    input: &VerifyRemoteConfigManifestInput,
) -> Result<Vec<u8>, String> {
    if input.schema_version != 1 || !matches!(input.channel.as_str(), "stable" | "canary") {
        return Err("invalid extensions schema or channel".to_string());
    }
    if input.modules.len() > 32 {
        return Err("too many extension modules".to_string());
    }
    let mut lines = vec![
        "hermes-remote-config-ext-v1".to_string(),
        input.schema_version.to_string(),
        input.channel.clone(),
        validate_single_line_token(&input.revision, "revision", false)?.to_string(),
        validate_single_line_token(&input.published_at, "publishedAt", false)?.to_string(),
    ];
    for (name, entry) in &input.modules {
        if !(2..=48).contains(&name.len())
            || !name.as_bytes()[0].is_ascii_lowercase()
            || !name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            return Err("invalid extension module name".to_string());
        }
        let version = validate_single_line_token(&entry.version, "module.version", true)?;
        if !is_valid_sha256_hex(&entry.sha256) || entry.bytes > 512 * 1024 {
            return Err(format!("invalid extension metadata for {name}"));
        }
        lines.push(format!("{name}:{version}:{}:{}", entry.sha256, entry.bytes));
    }
    Ok(lines.join("\n").into_bytes())
}

/// Extracts one or more SPKI Ed25519 public key PEM blocks from a configured
/// key bundle string to support zero-downtime key rotation.
///
/// Strictly rejects stray non-whitespace text or unterminated PEM blocks so
/// malformed key configuration fails closed rather than silently ignoring junk.
pub fn extract_public_key_pems(raw: &str) -> Result<Vec<String>, String> {
    let normalized = raw.trim().replace("\\n", "\n");
    if normalized.is_empty() {
        return Ok(Vec::new());
    }

    let mut blocks = Vec::new();
    let mut rest = normalized.as_str();
    while !rest.is_empty() {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        if !rest.starts_with(PEM_BEGIN_MARKER) {
            return Err("invalid_public_key_pem_bundle:unexpected_text".to_string());
        }
        let Some(end_offset) = rest.find(PEM_END_MARKER) else {
            return Err("invalid_public_key_pem_bundle:unterminated_block".to_string());
        };
        let end = end_offset + PEM_END_MARKER.len();
        let block = rest[..end].trim();
        let inner = &block[PEM_BEGIN_MARKER.len()..];
        if inner.contains(PEM_BEGIN_MARKER) {
            return Err("invalid_public_key_pem_bundle:nested_begin_marker".to_string());
        }
        blocks.push(block.to_string());
        rest = &rest[end..];
    }

    if blocks.is_empty() {
        return Err("invalid_public_key_pem_bundle:empty".to_string());
    }
    Ok(blocks)
}

/// Verifies a remote config manifest against a configured public key PEM bundle
/// (single PEM or concatenated multi-PEM for rotation).
pub fn verify_remote_config_manifest_with_key(
    input: &VerifyRemoteConfigManifestInput,
    public_key_pem_bundle: &str,
) -> VerifyRemoteConfigManifestResult {
    verify_manifest_signature(
        input,
        public_key_pem_bundle,
        build_canonical_manifest_payload,
    )
}

pub fn verify_remote_config_extensions_manifest_with_key(
    input: &VerifyRemoteConfigManifestInput,
    public_key_pem_bundle: &str,
) -> VerifyRemoteConfigManifestResult {
    verify_manifest_signature(
        input,
        public_key_pem_bundle,
        build_canonical_extensions_manifest_payload,
    )
}

fn verify_manifest_signature(
    input: &VerifyRemoteConfigManifestInput,
    public_key_pem_bundle: &str,
    canonical_payload: fn(&VerifyRemoteConfigManifestInput) -> Result<Vec<u8>, String>,
) -> VerifyRemoteConfigManifestResult {
    let pems = match extract_public_key_pems(public_key_pem_bundle) {
        Ok(blocks) if blocks.is_empty() => {
            return VerifyRemoteConfigManifestResult {
                verified: false,
                configured: false,
                reason: Some("remote_config_public_key_not_configured".to_string()),
            };
        }
        Ok(blocks) => blocks,
        Err(reason) => {
            return VerifyRemoteConfigManifestResult {
                verified: false,
                configured: true,
                reason: Some(reason),
            };
        }
    };

    // Validate EVERY PEM block in the rotation bundle up front so a malformed
    // secondary key fails closed instead of being masked by an earlier key match.
    for (idx, pem) in pems.iter().enumerate() {
        if let Err(err) = VerifyingKey::from_public_key_pem(pem) {
            return VerifyRemoteConfigManifestResult {
                verified: false,
                configured: true,
                reason: Some(format!(
                    "invalid_public_key_pem_bundle:malformed_key_at_{idx}:{err}"
                )),
            };
        }
    }

    let Some(sig) = input.signature.as_ref() else {
        return VerifyRemoteConfigManifestResult {
            verified: false,
            configured: true,
            reason: Some("missing_signature".to_string()),
        };
    };

    if sig.algorithm != "ed25519" {
        return VerifyRemoteConfigManifestResult {
            verified: false,
            configured: true,
            reason: Some(format!("unsupported_algorithm:{}", sig.algorithm)),
        };
    }

    if !is_valid_key_id(&sig.key_id) {
        return VerifyRemoteConfigManifestResult {
            verified: false,
            configured: true,
            reason: Some("invalid_key_id".to_string()),
        };
    }

    // Require canonical 64-byte base64 encoding matching Landing's signer.
    let decoded = match base64::engine::general_purpose::STANDARD.decode(&sig.value) {
        Ok(bytes)
            if bytes.len() == 64
                && base64::engine::general_purpose::STANDARD.encode(&bytes) == sig.value =>
        {
            bytes
        }
        _ => {
            return VerifyRemoteConfigManifestResult {
                verified: false,
                configured: true,
                reason: Some("invalid_signature_encoding".to_string()),
            };
        }
    };
    let _ = decoded;

    let payload = match canonical_payload(input) {
        Ok(bytes) => bytes,
        Err(reason) => {
            return VerifyRemoteConfigManifestResult {
                verified: false,
                configured: true,
                reason: Some(reason),
            };
        }
    };

    let mut last_error: Option<String> = None;
    for pem in &pems {
        match verify_payload_signature(&payload, &sig.value, pem) {
            Ok(()) => {
                return VerifyRemoteConfigManifestResult {
                    verified: true,
                    configured: true,
                    reason: None,
                };
            }
            Err(err) => {
                last_error = Some(err);
            }
        }
    }

    VerifyRemoteConfigManifestResult {
        verified: false,
        configured: true,
        reason: Some(last_error.unwrap_or_else(|| "signature_verification_failed".to_string())),
    }
}

#[tauri::command]
pub fn verify_remote_config_manifest(
    input: VerifyRemoteConfigManifestInput,
) -> AppResult<VerifyRemoteConfigManifestResult> {
    Ok(verify_remote_config_manifest_with_key(
        &input,
        APP_IDENTITY.remote_config_public_key_pem,
    ))
}

#[tauri::command]
pub fn verify_remote_config_extensions_manifest(
    input: VerifyRemoteConfigManifestInput,
) -> AppResult<VerifyRemoteConfigManifestResult> {
    Ok(verify_remote_config_extensions_manifest_with_key(
        &input,
        APP_IDENTITY.remote_config_public_key_pem,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
    use pretty_assertions::assert_eq;

    fn keypair(seed: u8) -> (SigningKey, String) {
        let signing_key = SigningKey::from_bytes(&[seed; 32]);
        let pem = signing_key
            .verifying_key()
            .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
            .unwrap();
        (signing_key, pem)
    }

    fn sample_manifest() -> VerifyRemoteConfigManifestInput {
        let mut modules = BTreeMap::new();
        for (name, sha, bytes) in [
            (
                "providers",
                "9dd7b6b09ffa78075c6a0e4da0ac8037ec04ae2e8473cff85edb4a68513d26e5",
                84601,
            ),
            (
                "about",
                "d146a326ea7c7c4741fe9ef3422b46b47222b78d6f101c706a883165344f1bbb",
                2983,
            ),
            (
                "announcements",
                "3296b821ad54456d6339e97205cd6c829767c2c24258beac2459336c34a68e21",
                1206,
            ),
            (
                "changelog",
                "e9e75c2bd6c3d4ba2f348737df29cc232e00cbba1fd29127fe6ae4b2c84f9601",
                11594,
            ),
            (
                "community",
                "9caf76b3b9d1a652896b345d6cad7e46f65685f2005e859ec596bc824ce00835",
                3066,
            ),
            (
                "recommendations",
                "a33c572d94925fcb60dfed19e461d311bff2bb088b1b2e31d999c410d20417d7",
                5079,
            ),
        ] {
            modules.insert(
                name.to_string(),
                RemoteConfigManifestModuleInput {
                    version: "2026.12.30.1".to_string(),
                    sha256: sha.to_string(),
                    bytes,
                },
            );
        }
        VerifyRemoteConfigManifestInput {
            schema_version: 1,
            channel: "stable".to_string(),
            revision: "2026.12.30.1".to_string(),
            published_at: "2026-12-30T04:00:00Z".to_string(),
            modules,
            signature: None,
        }
    }

    fn sign_manifest(key: &SigningKey, manifest: &mut VerifyRemoteConfigManifestInput) {
        let payload = build_canonical_manifest_payload(manifest).unwrap();
        let sig = key.sign(&payload);
        manifest.signature = Some(RemoteConfigSignatureInput {
            algorithm: "ed25519".to_string(),
            key_id: "rc-2026-v1".to_string(),
            value: base64::engine::general_purpose::STANDARD.encode(sig.to_bytes()),
        });
    }

    #[test]
    fn extension_payload_signs_unknown_modules_in_ascii_order_and_fails_closed() {
        let (key, pem) = keypair(42);
        let (_, other) = keypair(43);
        let mut manifest = sample_manifest();
        let meta = manifest.modules["about"].clone();
        manifest.modules.clear();
        let header = "hermes-remote-config-ext-v1\n1\nstable\n2026.12.30.1\n2026-12-30T04:00:00Z";
        assert_eq!(
            build_canonical_extensions_manifest_payload(&manifest).unwrap(),
            header.as_bytes()
        );
        for name in ["mcp-directory", "future0", "future-module", "error-hints"] {
            manifest.modules.insert(name.into(), meta.clone());
        }
        let line = format!("{}:{}:{}", meta.version, meta.sha256, meta.bytes);
        let expected = format!(
            "{header}\nerror-hints:{line}\nfuture-module:{line}\nfuture0:{line}\nmcp-directory:{line}"
        );
        assert_eq!(
            build_canonical_extensions_manifest_payload(&manifest).unwrap(),
            expected.as_bytes()
        );
        manifest.signature = Some(RemoteConfigSignatureInput {
            algorithm: "ed25519".into(),
            key_id: "rc-2026-v1".into(),
            value: base64::engine::general_purpose::STANDARD
                .encode(key.sign(expected.as_bytes()).to_bytes()),
        });
        let verify = verify_remote_config_extensions_manifest_with_key;
        assert!(verify(&manifest, &format!("{other}{pem}")).verified);
        assert!(!verify(&manifest, &format!("{pem}junk")).verified);
        assert!(
            !verify(
                &manifest,
                &format!("{pem}{PEM_BEGIN_MARKER}\nAAAA\n{PEM_END_MARKER}")
            )
            .verified
        );
        assert!(!verify(&manifest, "").configured);
        assert!(!verify_remote_config_manifest_with_key(&manifest, &pem).verified);
        manifest.modules.get_mut("future0").unwrap().bytes += 1;
        assert!(!verify(&manifest, &pem).verified);

        let mut core = sample_manifest();
        sign_manifest(&key, &mut core);
        assert!(!verify(&core, &pem).verified);
    }

    #[test]
    fn extensions_match_node_crypto_signatures_for_empty_and_future_modules() {
        // Independent Node crypto.sign(null, Buffer.from(lines.join("\n")), key) fixtures.
        let pem = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA5/3evh2dRBZsqfuK5C39ssTDu8ExcsbVZ928+dXGbCQ=\n-----END PUBLIC KEY-----\n";
        let mut input = VerifyRemoteConfigManifestInput {
            schema_version: 1,
            channel: "canary".into(),
            revision: "2026.12.31.1".into(),
            published_at: "2026-12-31T00:00:00Z".into(),
            modules: BTreeMap::new(),
            signature: Some(RemoteConfigSignatureInput {
                algorithm: "ed25519".into(),
                key_id: "rc-2026-v1".into(),
                value: "isl6QPIjPap6UM64HgF5uKmq8vHUEdkWy4zXuHN9eMk/obJlLbz70sNo/bgJJ5AxQuzAsyoNHsmVgOPqxdKjBw==".into(),
            }),
        };
        assert!(verify_remote_config_extensions_manifest_with_key(&input, pem).verified);
        for name in ["mcp-directory", "future-2", "error-hints"] {
            input.modules.insert(
                name.into(),
                RemoteConfigManifestModuleInput {
                    version: input.revision.clone(),
                    sha256: "a".repeat(64),
                    bytes: 128,
                },
            );
        }
        input.signature.as_mut().unwrap().value = "qYM2ZccEEW4EoucDKOngaqnnh1UeDawgMnxWaN36kINoxALi9utVUvlmZ+ih72JSARxkCz+Cq0uQv4G+bReBBA==".into();
        assert!(verify_remote_config_extensions_manifest_with_key(&input, pem).verified);
    }

    #[test]
    fn extension_manifest_rejects_invalid_names_count_and_fields() {
        let mut input = sample_manifest();
        let meta = input.modules["about"].clone();
        let build = build_canonical_extensions_manifest_payload;
        for invalid in [
            "",
            "a",
            "-ab",
            "2x",
            "AA",
            "a_b",
            "a.b",
            "a/b",
            "a\nb",
            "a中",
            &"a".repeat(49),
        ] {
            input.modules = BTreeMap::from([(invalid.to_owned(), meta.clone())]);
            assert!(build(&input).is_err());
        }
        input.modules = (0..32).map(|i| (format!("a{i}"), meta.clone())).collect();
        assert!(build(&input).is_ok());
        input.modules.insert("a".repeat(48), meta.clone());
        assert!(build(&input).is_err());
        input.modules.remove("a0");
        assert!(build(&input).is_ok());
        input.modules.get_mut("a1").unwrap().version = "1:injected".into();
        assert!(build(&input).is_err());
        input.modules.get_mut("a1").unwrap().version = "1".into();
        input.modules.get_mut("a1").unwrap().bytes = 512 * 1024 + 1;
        assert!(build(&input).is_err());
    }

    #[test]
    fn canonical_payload_matches_landing_contract_exact_bytes() {
        let manifest = sample_manifest();
        let text = String::from_utf8(build_canonical_manifest_payload(&manifest).unwrap()).unwrap();
        let expected = [
            "hermes-remote-config-v1",
            "1",
            "stable",
            "2026.12.30.1",
            "2026-12-30T04:00:00Z",
            "about:2026.12.30.1:d146a326ea7c7c4741fe9ef3422b46b47222b78d6f101c706a883165344f1bbb:2983",
            "announcements:2026.12.30.1:3296b821ad54456d6339e97205cd6c829767c2c24258beac2459336c34a68e21:1206",
            "changelog:2026.12.30.1:e9e75c2bd6c3d4ba2f348737df29cc232e00cbba1fd29127fe6ae4b2c84f9601:11594",
            "community:2026.12.30.1:9caf76b3b9d1a652896b345d6cad7e46f65685f2005e859ec596bc824ce00835:3066",
            "providers:2026.12.30.1:9dd7b6b09ffa78075c6a0e4da0ac8037ec04ae2e8473cff85edb4a68513d26e5:84601",
            "recommendations:2026.12.30.1:a33c572d94925fcb60dfed19e461d311bff2bb088b1b2e31d999c410d20417d7:5079",
        ]
        .join("\n");
        assert_eq!(text, expected);
        assert!(!text.ends_with('\n'));
    }

    #[test]
    fn valid_ed25519_signature_passes() {
        let (key, pem) = keypair(11);
        let mut manifest = sample_manifest();
        sign_manifest(&key, &mut manifest);

        let result = verify_remote_config_manifest_with_key(&manifest, &pem);
        assert_eq!(
            result,
            VerifyRemoteConfigManifestResult {
                verified: true,
                configured: true,
                reason: None,
            }
        );
    }

    #[test]
    fn tampered_revision_channel_module_hash_or_trailing_lf_fails() {
        let (key, pem) = keypair(13);
        let mut signed = sample_manifest();
        sign_manifest(&key, &mut signed);

        let mut bad_revision = signed.clone();
        bad_revision.revision = "2026.12.30.2".to_string();
        assert!(!verify_remote_config_manifest_with_key(&bad_revision, &pem).verified);

        let mut bad_channel = signed.clone();
        bad_channel.channel = "canary".to_string();
        assert!(!verify_remote_config_manifest_with_key(&bad_channel, &pem).verified);

        let mut bad_hash = signed.clone();
        bad_hash.modules.get_mut("providers").unwrap().sha256 = "0".repeat(64);
        assert!(!verify_remote_config_manifest_with_key(&bad_hash, &pem).verified);

        let mut bad_bytes = signed.clone();
        bad_bytes.modules.get_mut("providers").unwrap().bytes += 1;
        assert!(!verify_remote_config_manifest_with_key(&bad_bytes, &pem).verified);

        // Signing with an extra trailing LF must NOT verify against canonical payload.
        let mut trailing_lf_manifest = sample_manifest();
        let mut payload_with_lf = build_canonical_manifest_payload(&trailing_lf_manifest).unwrap();
        payload_with_lf.push(b'\n');
        let lf_sig = key.sign(&payload_with_lf);
        trailing_lf_manifest.signature = Some(RemoteConfigSignatureInput {
            algorithm: "ed25519".to_string(),
            key_id: "rc-2026-v1".to_string(),
            value: base64::engine::general_purpose::STANDARD.encode(lf_sig.to_bytes()),
        });
        assert!(!verify_remote_config_manifest_with_key(&trailing_lf_manifest, &pem).verified);
    }

    #[test]
    fn unconfigured_public_key_returns_configured_false_and_verified_false() {
        let manifest = sample_manifest();
        let result = verify_remote_config_manifest_with_key(&manifest, "");
        assert_eq!(result.configured, false);
        assert_eq!(result.verified, false);
        assert!(result.reason.is_some());

        // Baked community identity has a provisioned Ed25519 public key and fails closed on unsigned manifests.
        let cmd_result = verify_remote_config_manifest(manifest).unwrap();
        assert_eq!(cmd_result.configured, true);
        assert_eq!(cmd_result.verified, false);
        assert_eq!(cmd_result.reason.as_deref(), Some("missing_signature"));
    }

    #[test]
    fn baked_community_public_key_verifies_live_production_signature_contract() {
        let mut live_manifest = VerifyRemoteConfigManifestInput {
            schema_version: 1,
            channel: "stable".to_string(),
            revision: "2026.12.30.1".to_string(),
            published_at: "2026-12-30T04:00:00Z".to_string(),
            modules: BTreeMap::from([
                (
                    "about".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "d146a326ea7c7c4741fe9ef3422b46b47222b78d6f101c706a883165344f1bbb"
                            .to_string(),
                        bytes: 2983,
                    },
                ),
                (
                    "announcements".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "3296b821ad54456d6339e97205cd6c829767c2c24258beac2459336c34a68e21"
                            .to_string(),
                        bytes: 1206,
                    },
                ),
                (
                    "changelog".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "e9e75c2bd6c3d4ba2f348737df29cc232e00cbba1fd29127fe6ae4b2c84f9601"
                            .to_string(),
                        bytes: 11594,
                    },
                ),
                (
                    "community".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "9caf76b3b9d1a652896b345d6cad7e46f65685f2005e859ec596bc824ce00835"
                            .to_string(),
                        bytes: 3066,
                    },
                ),
                (
                    "providers".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "9dd7b6b09ffa78075c6a0e4da0ac8037ec04ae2e8473cff85edb4a68513d26e5"
                            .to_string(),
                        bytes: 84601,
                    },
                ),
                (
                    "recommendations".to_string(),
                    RemoteConfigManifestModuleInput {
                        version: "2026.12.30.1".to_string(),
                        sha256: "a33c572d94925fcb60dfed19e461d311bff2bb088b1b2e31d999c410d20417d7"
                            .to_string(),
                        bytes: 5079,
                    },
                ),
            ]),
            signature: Some(RemoteConfigSignatureInput {
                algorithm: "ed25519".to_string(),
                key_id: "rc-2026-v1".to_string(),
                value: "U+deDtojqex/tHpI/pHAaLwalbt5Wc1O/m6P/kP2bZFkxDAXvZ+4MSV6yN/1T0sBSbkhhd3LYKJZvAaB1pfxCg=="
                    .to_string(),
            }),
        };

        let ok = verify_remote_config_manifest(live_manifest.clone()).unwrap();
        assert_eq!(ok.configured, true);
        assert_eq!(ok.verified, true);
        assert_eq!(ok.reason, None);

        live_manifest.revision = "2026.12.30.2".to_string();
        let bad = verify_remote_config_manifest(live_manifest).unwrap();
        assert_eq!(bad.configured, true);
        assert_eq!(bad.verified, false);
    }

    #[test]
    fn multi_pem_rotation_accepts_old_or_new_key_and_rejects_unknown_key() {
        let (key_old, pem_old) = keypair(21);
        let (key_new, pem_new) = keypair(22);
        let (key_rogue, _) = keypair(23);
        let combined_pem = format!("{pem_old}\n{pem_new}");

        let mut signed_old = sample_manifest();
        sign_manifest(&key_old, &mut signed_old);
        assert!(verify_remote_config_manifest_with_key(&signed_old, &combined_pem).verified);

        let mut signed_new = sample_manifest();
        sign_manifest(&key_new, &mut signed_new);
        assert!(verify_remote_config_manifest_with_key(&signed_new, &combined_pem).verified);

        let mut signed_rogue = sample_manifest();
        sign_manifest(&key_rogue, &mut signed_rogue);
        let rogue_res = verify_remote_config_manifest_with_key(&signed_rogue, &combined_pem);
        assert_eq!(rogue_res.configured, true);
        assert_eq!(rogue_res.verified, false);
    }

    #[test]
    fn missing_signature_when_key_configured_fails_closed() {
        let (_, pem) = keypair(31);
        let manifest = sample_manifest();
        let res = verify_remote_config_manifest_with_key(&manifest, &pem);
        assert_eq!(res.configured, true);
        assert_eq!(res.verified, false);
        assert_eq!(res.reason.as_deref(), Some("missing_signature"));
    }

    #[test]
    fn verifies_exact_node_crypto_ed25519_spki_signature_parity() {
        // Real vector signed via Node.js `crypto.sign(null, payload, privateKey)`
        // matching Landing `scripts/remote-config-sign.mjs` byte-for-byte.
        const NODE_PUBLIC_KEY_PEM: &str = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAoecmIktul6zLVDCgGn3SRdt2jdCqr11VTkApXlTR3UI=\n-----END PUBLIC KEY-----\n";
        let mut manifest = sample_manifest();
        manifest.signature = Some(RemoteConfigSignatureInput {
            algorithm: "ed25519".to_string(),
            key_id: "rc-2026-v1".to_string(),
            value: "8S+ch27Hr9jKCVaLo7LLHNO2UOMydDPD5YS1RIwniBCMc+cL1BgNusGEcsBATK9u8YQnyKrLsuRu1BkRn8ycDQ==".to_string(),
        });

        let res = verify_remote_config_manifest_with_key(&manifest, NODE_PUBLIC_KEY_PEM);
        assert_eq!(
            res,
            VerifyRemoteConfigManifestResult {
                verified: true,
                configured: true,
                reason: None,
            }
        );
    }

    #[test]
    fn rejects_stray_text_or_unterminated_pem_blocks_fail_closed() {
        let (key, pem) = keypair(41);
        let mut manifest = sample_manifest();
        sign_manifest(&key, &mut manifest);

        let stray_prefix = format!("STRAY_GARBAGE\n{pem}");
        let res_prefix = verify_remote_config_manifest_with_key(&manifest, &stray_prefix);
        assert_eq!(res_prefix.configured, true);
        assert_eq!(res_prefix.verified, false);
        assert!(res_prefix
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("unexpected_text"));

        let stray_suffix = format!("{pem}\nTRAILING_JUNK");
        let res_suffix = verify_remote_config_manifest_with_key(&manifest, &stray_suffix);
        assert_eq!(res_suffix.configured, true);
        assert_eq!(res_suffix.verified, false);

        let unterminated = format!("{pem}\n-----BEGIN PUBLIC KEY-----\nAAAA");
        let res_unterm = verify_remote_config_manifest_with_key(&manifest, &unterminated);
        assert_eq!(res_unterm.configured, true);
        assert_eq!(res_unterm.verified, false);
        assert!(res_unterm
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("unterminated_block"));

        // Nested BEGIN marker inside a block MUST fail closed
        let nested_begin =
            "-----BEGIN PUBLIC KEY-----\nAAAA\n-----BEGIN PUBLIC KEY-----\nBBBB\n-----END PUBLIC KEY-----";
        let res_nested = verify_remote_config_manifest_with_key(&manifest, nested_begin);
        assert_eq!(res_nested.configured, true);
        assert_eq!(res_nested.verified, false);
        assert!(res_nested
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("nested_begin_marker"));

        // Multi-key rotation bundle: even when key #1 matches the signature, a
        // malformed key #2 MUST fail closed instead of returning early!
        let malformed_second = format!(
            "{pem}\n-----BEGIN PUBLIC KEY-----\nNOT_A_VALID_ED25519_SPKI_KEY==\n-----END PUBLIC KEY-----"
        );
        let res_malformed_second =
            verify_remote_config_manifest_with_key(&manifest, &malformed_second);
        assert_eq!(res_malformed_second.configured, true);
        assert_eq!(res_malformed_second.verified, false);
        assert!(res_malformed_second
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("malformed_key_at_1"));
    }
}
