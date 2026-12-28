//! Windows control transport. Path normalization and peer policy are pure so
//! Unix CI exercises the same decisions as the native client.
use sha2::{Digest, Sha256};

pub fn normalize_windows_pipe_home(canonical: &str) -> String {
    let path = canonical.replace('/', r"\").to_lowercase();
    if let Some(unc) = path.strip_prefix(r"\\?\unc\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
    }
}

pub fn windows_pipe_name(canonical: &str) -> String {
    let hash = Sha256::digest(normalize_windows_pipe_home(canonical).as_bytes());
    format!(r"\\.\pipe\hermes-gateway-{}", &format!("{hash:x}")[..16])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum RefusedOwner {
    #[error("gateway_elevated: restart the gateway without administrator privileges")]
    GatewayElevated,
    #[error("gateway_other_session: restart the gateway in this Windows session")]
    GatewayOtherSession,
    #[error("authorization: cannot verify named-pipe peer")]
    Unverified,
}

const ADMINISTRATORS: &str = "S-1-5-32-544";

#[derive(Debug)]
pub struct PipeSecurity {
    pub owner: String,
    pub aces: Vec<(u8, String)>,
}

#[derive(Debug)]
pub struct PipeServer<'a> {
    pub own_sid: &'a str,
    pub process_sid: Option<&'a str>,
    pub pipe: Option<&'a PipeSecurity>,
    pub own_elevated: bool,
    pub server_elevated: Option<bool>,
    pub own_session: Option<u32>,
    pub server_session: Option<u32>,
}

/// Mirrors runtime_bootstrap_windows.judge_pipe_server. The DACL may explain
/// an inaccessible process but cannot authenticate one. Desktop additionally
/// refuses a known session mismatch even for a readable, same-user process.
pub fn judge_pipe_server(facts: PipeServer<'_>) -> Result<(), RefusedOwner> {
    use RefusedOwner::*;
    let admin_owner = facts.pipe.is_some_and(|p| p.owner == ADMINISTRATORS);
    let elevated = if let Some(sid) = facts.process_sid {
        if sid != facts.own_sid {
            return Err(Unverified);
        }
        facts.server_elevated.unwrap_or(admin_owner)
    } else {
        let pipe = facts.pipe.ok_or(Unverified)?;
        if !(admin_owner || pipe.owner == facts.own_sid)
            || !matches!(pipe.aces.as_slice(), [(0,sid)] if sid == facts.own_sid)
        {
            return Err(Unverified);
        }
        admin_owner || facts.server_session.is_some()
    };
    if matches!((facts.own_session,facts.server_session),(Some(a),Some(b)) if a != b) {
        return Err(GatewayOtherSession);
    }
    if !facts.own_elevated && elevated {
        return Err(GatewayElevated);
    }
    if facts.process_sid.is_none() {
        return Err(Unverified);
    }
    Ok(())
}

// Both opening and waiting for a busy pipe can race the server going away.
#[cfg(any(windows, test))]
fn pipe_open_error(error: std::io::Error) -> super::gateway_control::GatewayControlError {
    use super::gateway_control::GatewayControlError;
    if error.kind() == std::io::ErrorKind::NotFound {
        GatewayControlError::StaleOwner("gateway pipe absent".into())
    } else {
        GatewayControlError::Io(error.to_string())
    }
}

#[cfg(windows)]
pub(super) use native::{exchange, mint};

#[cfg(windows)]
mod native {
    use super::*;
    use crate::process::gateway_control::{
        control_ticket_request, parse_control_socket_reply, GatewayControlError as Error,
        GatewayEndpoint, GatewayTicketPurpose,
    };
    use std::ffi::c_void;
    use std::io;
    use std::mem::{size_of, size_of_val};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::null_mut;
    use std::time::Instant;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
    use windows_sys::Win32::{
        Foundation::{LocalFree, ERROR_PIPE_BUSY, ERROR_SEM_TIMEOUT, HANDLE},
        Security::{
            Authorization::{ConvertSidToStringSidW, GetSecurityInfo, SE_KERNEL_OBJECT},
            GetAce, GetTokenInformation, IsValidAcl, IsValidSid, TokenElevation, TokenUser,
            ACE_HEADER, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSID,
            TOKEN_ELEVATION, TOKEN_QUERY, TOKEN_USER,
        },
        Storage::FileSystem::{SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT},
        System::{
            Pipes::{GetNamedPipeServerProcessId, GetNamedPipeServerSessionId, WaitNamedPipeW},
            RemoteDesktop::ProcessIdToSessionId,
            Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };

    struct LocalAllocation(*mut c_void);
    impl Drop for LocalAllocation {
        fn drop(&mut self) {
            // SAFETY: GetSecurityInfo / ConvertSidToStringSidW allocate with LocalAlloc.
            unsafe {
                LocalFree(self.0);
            }
        }
    }

    // SAFETY: caller keeps the descriptor/token buffer containing sid alive.
    unsafe fn sid_text(sid: PSID) -> Option<String> {
        let mut text = null_mut();
        if sid.is_null() || IsValidSid(sid) == 0 || ConvertSidToStringSidW(sid, &mut text) == 0 {
            return None;
        }
        let _allocation = LocalAllocation(text.cast());
        let mut len = 0;
        while *text.add(len) != 0 {
            len += 1;
        }
        String::from_utf16(std::slice::from_raw_parts(text, len)).ok()
    }

    fn process_identity(pid: u32) -> Option<(String, Option<bool>)> {
        // SAFETY: each successful handle acquisition transfers ownership once.
        // TOKEN_USER and its variable-length SID share an aligned allocation.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let process = OwnedHandle::from_raw_handle(process);
            let mut token = null_mut();
            if OpenProcessToken(process.as_raw_handle(), TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let token = OwnedHandle::from_raw_handle(token);
            let mut len = 0;
            GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut len);
            if !(size_of::<TOKEN_USER>()..=65536).contains(&(len as usize)) {
                return None;
            }
            let mut buffer = vec![0usize; (len as usize).div_ceil(size_of::<usize>())];
            if GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                buffer.as_mut_ptr().cast(),
                len,
                &mut len,
            ) == 0
            {
                return None;
            }
            let sid = sid_text((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid)?;
            let mut elevation = TOKEN_ELEVATION::default();
            let elevated = (GetTokenInformation(
                token.as_raw_handle(),
                TokenElevation,
                (&raw mut elevation).cast(),
                size_of_val(&elevation) as u32,
                &mut len,
            ) != 0)
                .then_some(elevation.TokenIsElevated != 0);
            Some((sid, elevated))
        }
    }

    fn pipe_security(handle: HANDLE) -> Option<PipeSecurity> {
        // SAFETY: pointers returned by GetSecurityInfo borrow the allocation
        // until _descriptor drops. Only plain allow/deny ACEs have a SID at +8.
        unsafe {
            let (mut owner, mut acl, mut descriptor) = (null_mut(), null_mut(), null_mut());
            if GetSecurityInfo(
                handle,
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            ) != 0
            {
                return None;
            }
            let _descriptor = LocalAllocation(descriptor);
            let owner = sid_text(owner)?;
            let mut aces = Vec::new();
            if !acl.is_null() {
                if IsValidAcl(acl) == 0 {
                    return None;
                }
                for index in 0..(*acl).AceCount {
                    let mut ace = null_mut();
                    if GetAce(acl, index.into(), &mut ace) == 0 || ace.is_null() {
                        return None;
                    }
                    let header = &*ace.cast::<ACE_HEADER>();
                    let sid = if matches!(header.AceType, 0 | 1) {
                        if header.AceSize < 16 {
                            return None;
                        }
                        let sid = ace.cast::<u8>().add(8);
                        // SID length is 8 + 4 * SubAuthorityCount.
                        if 16 + 4 * u16::from(*sid.add(1)) > header.AceSize {
                            return None;
                        }
                        sid_text(sid.cast())?
                    } else {
                        String::new()
                    };
                    aces.push((header.AceType, sid));
                }
            }
            Some(PipeSecurity { owner, aces })
        }
    }

    fn verify(pipe: &NamedPipeClient) -> Result<u32, RefusedOwner> {
        let handle = pipe.as_raw_handle();
        let own_pid = std::process::id();
        let (mut pid, mut own_session, mut server_session) = (0, 0, 0);
        // SAFETY: the live pipe is borrowed throughout. Session is queried
        // from the pipe itself, not a second process opened using the PID.
        unsafe {
            if GetNamedPipeServerProcessId(handle, &mut pid) == 0
                || pid == 0
                || ProcessIdToSessionId(own_pid, &mut own_session) == 0
                || GetNamedPipeServerSessionId(handle, &mut server_session) == 0
            {
                return Err(RefusedOwner::Unverified);
            }
        }
        let (own_sid, elevated) = process_identity(own_pid).ok_or(RefusedOwner::Unverified)?;
        let server = process_identity(pid);
        let security = pipe_security(handle);
        judge_pipe_server(PipeServer {
            own_sid: &own_sid,
            own_elevated: elevated.ok_or(RefusedOwner::Unverified)?,
            process_sid: server.as_ref().map(|(sid, _)| sid.as_str()),
            server_elevated: server.as_ref().and_then(|(_, e)| *e),
            pipe: security.as_ref(),
            own_session: Some(own_session),
            server_session: Some(server_session),
        })?;
        Ok(pid)
    }

    fn timeout() -> Error {
        Error::Timeout("gateway pipe deadline".into())
    }

    async fn open(name: &str, deadline: Instant) -> Result<NamedPipeClient, Error> {
        let mut options = ClientOptions::new();
        options.security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION);
        loop {
            if Instant::now() >= deadline {
                return Err(timeout());
            }
            match options.open(name) {
                Ok(pipe) => return Ok(pipe),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => (),
                Err(e) => return Err(pipe_open_error(e)),
            }
            let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
            tokio::task::spawn_blocking(move || {
                let remaining = deadline
                    .checked_duration_since(Instant::now())
                    .ok_or_else(timeout)?;
                let millis = remaining.as_millis().clamp(1, u128::from(u32::MAX - 1)) as u32;
                // SAFETY: terminated UTF-16 path lives through this bounded wait.
                if unsafe { WaitNamedPipeW(wide.as_ptr(), millis) } == 0 {
                    let e = io::Error::last_os_error();
                    if e.raw_os_error() == Some(ERROR_SEM_TIMEOUT as i32) {
                        return Err(timeout());
                    }
                    return Err(pipe_open_error(e));
                }
                Ok(())
            })
            .await
            .map_err(|e| Error::Io(e.to_string()))??;
        }
    }

    pub(crate) async fn mint(
        endpoint: &GatewayEndpoint,
        purpose: GatewayTicketPurpose,
        deadline: Instant,
    ) -> Result<String, Error> {
        endpoint.validate_local()?;
        let request = control_ticket_request(endpoint, purpose)?;
        let (line, _) = exchange(
            std::path::Path::new(endpoint.effective_control_home()),
            &request,
            None,
            deadline,
        )
        .await?;
        parse_control_socket_reply(&line, endpoint)
    }

    pub(crate) async fn exchange(
        home: &std::path::Path,
        request: &str,
        expected: Option<&crate::process::process_util::Peer>,
        deadline: Instant,
    ) -> Result<(String, u32), Error> {
        let exchange = async {
            let home = tokio::fs::canonicalize(home)
                .await
                .map_err(|err| Error::Io(err.to_string()))?;
            let name = windows_pipe_name(
                home.to_str()
                    .ok_or_else(|| Error::InvalidEndpoint("non-UTF8 control home".into()))?,
            );
            let mut pipe = open(&name, deadline).await?;
            let pid = verify(&pipe)?;
            if expected.is_some_and(|peer| peer.pid != pid || !peer.verify()) {
                return Err(Error::RefusedOwner(RefusedOwner::Unverified));
            }
            pipe.write_all(request.as_bytes())
                .await
                .map_err(|e| Error::Io(e.to_string()))?;
            const MAX_RESPONSE: u64 = 512 * 1024;
            let mut buf = Vec::new();
            // One handle per request. Drop the temporary reader (and pipe)
            // before parsing. Reject EOF without a newline, even for valid JSON.
            BufReader::new(pipe.take(MAX_RESPONSE + 2))
                .read_until(b'\n', &mut buf)
                .await
                .map_err(|e| Error::Io(e.to_string()))?;
            if buf.is_empty() && expected.is_some() {
                return Err(Error::Io("gateway closed the control pipe".into()));
            }
            if buf.pop() != Some(b'\n') || buf.len() as u64 > MAX_RESPONSE {
                return Err(Error::Protocol(
                    "invalid gateway pipe response length or terminator".into(),
                ));
            }
            let line = std::str::from_utf8(&buf).map_err(|e| Error::Protocol(e.to_string()))?;
            Ok((line.to_owned(), pid))
        };
        tokio::time::timeout_at(deadline.into(), exchange)
            .await
            .map_err(|_| timeout())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use RefusedOwner::*;

    #[test]
    fn absent_pipe_during_open_or_wait_is_stale_but_access_denied_is_not() {
        use crate::process::gateway_control::GatewayControlError;
        use std::io::ErrorKind;
        assert!(matches!(
            pipe_open_error(ErrorKind::NotFound.into()),
            GatewayControlError::StaleOwner(_)
        ));
        assert!(matches!(
            pipe_open_error(ErrorKind::PermissionDenied.into()),
            GatewayControlError::Io(_)
        ));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn native_minter_uses_one_pipe_handle_for_one_line_without_a_cli() {
        use crate::process::gateway_control::{
            GatewayEndpoint, GatewayTicketPurpose, NativeGatewayClient,
        };
        use std::time::Duration;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::windows::named_pipe::ServerOptions;

        let dir = tempfile::tempdir().unwrap();
        let home = dir
            .path()
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        let name = windows_pipe_name(&home);
        let server = ServerOptions::new()
            .first_pipe_instance(true)
            .create(&name)
            .unwrap();
        let endpoint = GatewayEndpoint {
            profile_id: home,
            instance_id: "test".into(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: "http://127.0.0.1:9120".into(),
            capabilities: vec!["session-authority-v1".into()],
            supervisor: String::new(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        let task = tokio::spawn(async move {
            server.connect().await.unwrap();
            let mut stream = BufReader::new(server);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            let request: serde_json::Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["verb"], "session-ticket");
            assert_eq!(request["params"]["scope"], "host");
            let response = serde_json::json!({"id":1,"protocol":1,"ok":true,"result":{
                "ticket":"one","profile_id":request["params"]["profile_id"],"instance_id":"test"}});
            stream
                .write_all(format!("{response}\n").as_bytes())
                .await
                .unwrap();
            line.clear();
            assert!(!matches!(stream.read_line(&mut line).await, Ok(n) if n > 0));
        });
        let client = NativeGatewayClient::new(endpoint, None, vec![], vec![]);
        let ticket = client
            .mint_ticket(
                GatewayTicketPurpose::Interactive,
                None,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(ticket, "one");
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn core_windows_pipe_names() {
        // hashlib.sha256(ntpath.normcase(resolved).encode()).hexdigest()[:16]
        for (path, hash) in [
            (r"C:\Users\Enzo\.hermes", "8301298e08ac6e34"),
            (r"\\?\C:\USERS\ENZO\.hermes", "8301298e08ac6e34"),
            ("D:/Desktop Data/Hermes-Home", "1906558f9e5942e0"),
            (r"C:\用户\Alice\档案", "d3ad1fa702a94318"),
            (r"\\?\UNC\Server\Share\Hermes", "f29e3e981115eabe"),
            (r"\\Server\Share\Hermes", "f29e3e981115eabe"),
        ] {
            assert_eq!(
                windows_pipe_name(path),
                format!(r"\\.\pipe\hermes-gateway-{hash}")
            );
        }
    }

    const USER: &str = "S-1-5-21-1000";
    fn facts() -> PipeServer<'static> {
        PipeServer {
            own_sid: USER,
            process_sid: Some(USER),
            pipe: None,
            own_elevated: false,
            server_elevated: Some(false),
            own_session: Some(7),
            server_session: Some(7),
        }
    }

    #[test]
    fn readable_token_sid_elevation_and_session_are_independent() {
        assert!(judge_pipe_server(facts()).is_ok());
        assert_eq!(
            judge_pipe_server(PipeServer {
                process_sid: Some("other"),
                ..facts()
            }),
            Err(Unverified)
        );
        assert_eq!(
            judge_pipe_server(PipeServer {
                server_session: Some(4),
                ..facts()
            }),
            Err(GatewayOtherSession)
        );
        assert_eq!(
            judge_pipe_server(PipeServer {
                server_elevated: Some(true),
                ..facts()
            }),
            Err(GatewayElevated)
        );
        assert!(judge_pipe_server(PipeServer {
            own_elevated: true,
            server_elevated: Some(true),
            ..facts()
        })
        .is_ok());
        let admin = PipeSecurity {
            owner: ADMINISTRATORS.into(),
            aces: vec![(0, USER.into())],
        };
        assert_eq!(
            judge_pipe_server(PipeServer {
                pipe: Some(&admin),
                server_elevated: None,
                ..facts()
            }),
            Err(GatewayElevated)
        );
        assert!(judge_pipe_server(PipeServer {
            pipe: Some(&admin),
            ..facts()
        })
        .is_ok());
    }

    #[test]
    fn unreadable_process_never_grants_access_even_for_private_pipe() {
        fn judge(pipe: Option<&PipeSecurity>) -> Result<(), RefusedOwner> {
            judge_pipe_server(PipeServer {
                process_sid: None,
                server_elevated: None,
                pipe,
                ..facts()
            })
        }
        let mut security = PipeSecurity {
            owner: USER.into(),
            aces: vec![(0, USER.into())],
        };
        assert_eq!(judge(None), Err(Unverified));
        assert_eq!(judge(Some(&security)), Err(GatewayElevated));
        assert_eq!(
            judge_pipe_server(PipeServer {
                process_sid: None,
                pipe: Some(&security),
                server_session: Some(2),
                ..facts()
            }),
            Err(GatewayOtherSession)
        );
        security.owner = "other".into();
        assert_eq!(judge(Some(&security)), Err(Unverified));
        security.owner = ADMINISTRATORS.into();
        assert_eq!(judge(Some(&security)), Err(GatewayElevated));
        for aces in [
            vec![],
            vec![(1, USER.into())],
            vec![(0, "other".into())],
            vec![(0, USER.into()), (0, "other".into())],
        ] {
            security.aces = aces;
            assert_eq!(judge(Some(&security)), Err(Unverified));
        }
    }
}
