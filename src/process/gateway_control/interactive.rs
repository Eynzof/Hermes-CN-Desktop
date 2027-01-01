//! Profile routing for the POSIX interactive ticket fallback.
use super::{GatewayControlError, GatewayEndpoint, GatewayTicketPurpose, NativeGatewayClient};
use std::time::Instant;

impl NativeGatewayClient {
    pub(super) async fn mint_interactive_via_bridge(
        &self,
        routed: GatewayEndpoint,
        deadline: Instant,
    ) -> Result<String, GatewayControlError> {
        let purpose = GatewayTicketPurpose::Interactive;
        // Core's tickets --serve rejects a profile field on interactive
        // requests. Discover from the selected home in a separate child
        // so the cached host bridge stays pinned to its original home.
        if routed.profile_id == self.endpoint.profile_id {
            return self.mint_via_bridge_until(purpose, None, deadline).await;
        }
        let mut env = self.cli_env.clone();
        env.push(("HERMES_HOME".into(), routed.profile_id.clone()));
        Self::new(
            routed,
            self.cli_program.clone(),
            self.cli_base_args.clone(),
            env,
        )
        .mint_via_bridge_until(purpose, None, deadline)
        .await
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::process::gateway_control::{routed_gateway_endpoint, tests::sample_endpoint};
    use std::time::Duration;

    #[tokio::test]
    async fn audio_bridge_mints_in_the_selected_home_without_a_profile_field() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let work = root.join("profiles/work");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o770)).unwrap();
        std::fs::set_permissions(&work, std::fs::Permissions::from_mode(0o700)).unwrap();
        let endpoint = sample_endpoint(root.to_str().unwrap());
        let routed = routed_gateway_endpoint(&endpoint, Some("work")).unwrap();
        let hello = serde_json::json!({"type":"hello","protocol":1,"endpoint":routed});
        let script = root.join("voice.sh");
        std::fs::write(
            &script,
            format!(
                r#"
            test "$HERMES_HOME" = "$EXPECTED" || exit 2
            printf '%s\n' '{hello}'
            read -r request || exit 3
            case "$request" in *'"profile"'*) exit 4 ;; esac
            printf '%s\n' '{{"id":1,"ok":true,"ticket":"work"}}'
        "#
            ),
        )
        .unwrap();
        let client = NativeGatewayClient::new(
            endpoint,
            Some("/bin/sh".into()),
            vec![script.to_string_lossy().into_owned()],
            vec![("EXPECTED".into(), work.to_string_lossy().into_owned())],
        );
        let ticket = client
            .mint_ticket(
                GatewayTicketPurpose::Interactive,
                Some("work"),
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(ticket, "work");
        assert!(client.bridge.lock().await.is_none());
    }
}
