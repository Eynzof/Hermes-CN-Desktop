//! Windows can keep a freshly probed executable open briefly (Prism / AV).
//! Keep renames on the same volume and give each directory operation up to
//! eight seconds of backoff. Other platforms never sleep.
use std::{fs, io, path::Path, time::Duration};

const BACKOFF_MS: &[u64] = &[
    50, 100, 150, 250, 350, 500, 600, 1000, 1000, 1000, 1000, 1000, 1000,
];

pub(in crate::process) fn rename(from: &Path, to: &Path) -> io::Result<()> {
    retry_windows_lock(
        cfg!(windows),
        from,
        Some(to),
        || fs::rename(from, to),
        std::thread::sleep,
    )
}

pub(in crate::process) fn remove_dir_all(path: &Path) -> io::Result<()> {
    retry_windows_lock(
        cfg!(windows),
        path,
        None,
        || fs::remove_dir_all(path),
        std::thread::sleep,
    )
}

fn retry_windows_lock(
    windows: bool,
    from: &Path,
    to: Option<&Path>,
    mut operation: impl FnMut() -> io::Result<()>,
    mut pause: impl FnMut(Duration),
) -> io::Result<()> {
    let mut attempt = 1;
    loop {
        let err = match operation() {
            Ok(()) => return Ok(()),
            Err(err) => err,
        };
        let locked = err.kind() == io::ErrorKind::PermissionDenied
            || matches!(err.raw_os_error(), Some(5 | 32));
        if !windows || !locked {
            return Err(err);
        }
        let action = match to {
            Some(to) => format!("rename {} -> {}", from.display(), to.display()),
            None => format!("remove_dir_all {}", from.display()),
        };
        let delay = BACKOFF_MS.get(attempt - 1);
        log::warn!(
            "Runtime {action} failed (attempt {attempt}/{}, raw_os_error={:?}): {err}; {}",
            BACKOFF_MS.len() + 1,
            err.raw_os_error(),
            delay.map_or_else(
                || "retries exhausted".to_owned(),
                |ms| format!("retry in {ms} ms")
            ),
        );
        let Some(&ms) = delay else {
            return Err(err);
        };
        pause(Duration::from_millis(ms));
        attempt += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::io::{Error, ErrorKind};

    #[test]
    fn windows_locks_clear_after_increasing_delays() {
        let mut errors = [
            Error::from_raw_os_error(5),
            Error::from_raw_os_error(32),
            Error::from(ErrorKind::PermissionDenied),
        ]
        .into_iter();
        let mut delays = Vec::new();
        retry_windows_lock(
            true,
            Path::new("staging"),
            Some(Path::new("target")),
            || errors.next().map_or(Ok(()), Err),
            |delay| delays.push(delay.as_millis()),
        )
        .unwrap();
        assert_eq!(delays, [50, 100, 150]);
    }

    #[test]
    fn persistent_windows_lock_returns_last_error_after_eight_seconds() {
        let mut attempts = 0;
        let mut elapsed = Duration::ZERO;
        let err = retry_windows_lock(
            true,
            Path::new("staging"),
            None,
            || {
                attempts += 1;
                Err(Error::from_raw_os_error(if attempts == 1 { 5 } else { 32 }))
            },
            |delay| elapsed += delay,
        )
        .unwrap_err();
        assert_eq!(err.raw_os_error(), Some(32));
        assert_eq!(elapsed, Duration::from_secs(8));
        assert_eq!(attempts, 14);
    }

    #[test]
    fn permanent_errors_and_non_windows_locks_return_immediately() {
        for (windows, error) in [
            (true, Error::from(ErrorKind::NotFound)),
            (true, Error::from(ErrorKind::AlreadyExists)),
            (false, Error::from(ErrorKind::PermissionDenied)),
            (false, Error::from_raw_os_error(5)),
            (false, Error::from_raw_os_error(32)),
        ] {
            let kind = error.kind();
            let mut error = Some(error);
            let err = retry_windows_lock(
                windows,
                Path::new("staging"),
                None,
                || Err(error.take().expect("must not retry")),
                |_| panic!("must not sleep"),
            )
            .unwrap_err();
            assert_eq!(err.kind(), kind);
        }
    }
}
