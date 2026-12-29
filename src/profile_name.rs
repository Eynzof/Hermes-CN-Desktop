//! Shared Desktop-side profile name and identity validation.
//!
//! Core and the renderer accept 1–64 characters. Keeping every native entry
//! point on this single validator prevents switching, migration, and cron-run
//! proxy routes from drifting to a narrower limit.

use regex::Regex;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

static PROFILE_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$").expect("valid profile name regex")
});

pub(crate) fn is_valid_profile_name(name: &str) -> bool {
    PROFILE_NAME_RE.is_match(name)
}

/// Exact Core profile identity markers (`hermes_constants.py::_PROFILE_IDENTITY_MARKERS`).
const CORE_PROFILE_IDENTITY_MARKERS: &[&str] = &[
    "config.yaml",
    ".env",
    "SOUL.md",
    "profile.yaml",
    "auth.json",
    "state.db",
];

/// Mirrors Core `hermes_constants.py::named_profile_has_identity`: a directory
/// under `profiles/` is served by Core only if it carries at least one identity
/// marker file or symlink.
pub(crate) fn profile_has_core_identity(profile_home: &Path) -> bool {
    if !profile_home.is_dir() {
        return false;
    }
    CORE_PROFILE_IDENTITY_MARKERS.iter().any(|marker| {
        let path = profile_home.join(marker);
        match fs::symlink_metadata(&path) {
            Ok(meta) => meta.file_type().is_symlink() || meta.is_file(),
            Err(_) => false,
        }
    })
}

pub(crate) fn profile_is_tombstoned(target_home: &Path) -> bool {
    let (Some(parent), Some(name)) = (target_home.parent(), target_home.file_name()) else {
        return false;
    };
    // Treat unreadable deletion records as a reason to defer, never as a live profile.
    !marker_absent(&parent.join(".deleted").join(name))
}

fn marker_absent(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(err) if err.kind() == std::io::ErrorKind::NotFound)
}

/// The default home is prepared by desktop startup. A named home must also
/// pass cn.16's _iter_named_profile_dirs and named_profile_is_live gates.
pub(crate) fn can_seed_curated_skills(home: &Path, is_named: bool) -> bool {
    if !fs::symlink_metadata(home).is_ok_and(|m| m.is_dir())
        || !marker_absent(&home.join(".no-bundled-skills"))
    {
        return false;
    }
    if !is_named {
        return true;
    }
    let Some(parent) = home.parent() else {
        return false;
    };
    let Some(name) = home.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name != "default"
        && is_valid_profile_name(name)
        && !name.bytes().any(|b| b.is_ascii_uppercase())
        && fs::symlink_metadata(parent).is_ok_and(|m| m.is_dir())
        && parent
            .parent()
            .is_some_and(|base| fs::symlink_metadata(base).is_ok_and(|m| m.is_dir()))
        && !profile_is_tombstoned(home)
        && profile_has_core_identity(home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_core_length_boundary() {
        assert!(is_valid_profile_name(&"a".repeat(64)));
        assert!(!is_valid_profile_name(&"a".repeat(65)));
    }

    #[test]
    fn rejects_unsafe_path_shapes() {
        for name in ["", "../profile", "a/b", "a b", "-leading", "_leading"] {
            assert!(
                !is_valid_profile_name(name),
                "unexpectedly accepted {name:?}"
            );
        }
    }
}
