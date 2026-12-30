use std::process::Command;

/// Apply defaults after .env and launch policy, including explicit empty values
/// and env_remove entries. Inherited user overrides take precedence as well.
pub(super) fn apply_defaults(
    cmd: &mut Command,
    identity: &crate::identity::AppIdentity,
    inherited: impl Fn(&str) -> bool,
) {
    let explicit = |cmd: &Command, key: &str| {
        cmd.get_envs()
            .any(|(name, _)| name.eq_ignore_ascii_case(key))
            || inherited(key)
    };
    const CATALOG: &str = "HERMES_MODEL_CATALOG_URL";
    const ENABLED: &str = "HERMES_CN_SKILLS_REGISTRY_ENABLED";
    if !identity.model_catalog_url.is_empty() && !explicit(cmd, CATALOG) {
        cmd.env(CATALOG, identity.model_catalog_url);
    }
    if !identity.skills_registry_url.is_empty()
        && !identity.skills_registry_root_key.is_empty()
        && !explicit(cmd, ENABLED)
    {
        cmd.env(ENABLED, "1");
        for (key, value) in [
            (
                "HERMES_CN_SKILLS_REGISTRY_URL",
                identity.skills_registry_url,
            ),
            (
                "HERMES_CN_SKILLS_REGISTRY_ROOT_KEY",
                identity.skills_registry_root_key,
            ),
        ] {
            if !explicit(cmd, key) {
                cmd.env(key, value);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hub_defaults_respect_launch_overrides_and_isolation() {
        use crate::identity::{AppIdentity, APP_IDENTITY};
        use std::ffi::OsStr;

        const CATALOG: &str = "HERMES_MODEL_CATALOG_URL";
        const ENABLED: &str = "HERMES_CN_SKILLS_REGISTRY_ENABLED";
        const URL: &str = "HERMES_CN_SKILLS_REGISTRY_URL";
        const KEY: &str = "HERMES_CN_SKILLS_REGISTRY_ROOT_KEY";
        let identity = AppIdentity {
            model_catalog_url: "https://example.org/catalog",
            skills_registry_url: "https://example.org",
            skills_registry_root_key: "pin",
            ..APP_IDENTITY
        };
        let mut cmd = Command::new("gateway");
        cmd.env("NO_PROXY", "localhost").env("HTTPS_PROXY", "proxy");
        apply_defaults(&mut cmd, &identity, |_| false);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        for (name, value) in [
            (CATALOG, identity.model_catalog_url),
            (ENABLED, "1"),
            (URL, identity.skills_registry_url),
            (KEY, "pin"),
            ("NO_PROXY", "localhost"),
            ("HTTPS_PROXY", "proxy"),
        ] {
            assert_eq!(vars[OsStr::new(name)], Some(OsStr::new(value)));
        }

        let mut cmd = Command::new("gateway");
        cmd.env(CATALOG, "").env(ENABLED, "0");
        apply_defaults(&mut cmd, &identity, |_| false);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        assert_eq!(vars.len(), 2);
        assert_eq!(vars[OsStr::new(ENABLED)], Some(OsStr::new("0")));
        assert_eq!(vars[OsStr::new(CATALOG)], Some(OsStr::new("")));

        let mut cmd = Command::new("gateway");
        cmd.env(URL, "custom").env_remove(KEY);
        apply_defaults(&mut cmd, &identity, |key| key == CATALOG);
        let vars = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
        assert_eq!(vars.len(), 3);
        assert_eq!(vars[OsStr::new(URL)], Some(OsStr::new("custom")));
        assert_eq!(vars[OsStr::new(KEY)], None);
        assert_eq!(vars[OsStr::new(ENABLED)], Some(OsStr::new("1")));

        for (url, key) in [("", ""), ("", "pin"), ("https://example.org", "")] {
            let mut cmd = Command::new("gateway");
            let isolated = AppIdentity {
                model_catalog_url: "",
                skills_registry_url: url,
                skills_registry_root_key: key,
                ..identity
            };
            apply_defaults(&mut cmd, &isolated, |_| false);
            assert_eq!(cmd.get_envs().count(), 0);
        }
    }
}
