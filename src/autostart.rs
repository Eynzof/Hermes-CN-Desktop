//! 开机自启（App 层，默认关）。
//!
//! 每个平台只写一条「登录时打开本应用」的记录，删掉就是关闭：
//! - macOS：`~/Library/LaunchAgents/<label>.plist`，内容是执行一次 `open`。不让
//!   launchd 直接拉起主程序：那样主程序会带上 launchd 的任务环境（内核据此判断
//!   自己是不是系统服务），更新后重启的新进程也会随旧任务一起被清掉。
//! - Windows：`HKCU\...\Run`。任务管理器里的「禁用」记在 `StartupApproved`，照它显示。
//! - Linux：`~/.config/autostart/<name>.desktop`。
//!
//! 这和内核自带的 launchd 网关服务无关，本应用不使用那个服务。

use std::path::{Path, PathBuf};

use serde::Serialize;

/// 由系统登录项启动时带的参数：主窗口不弹出来，只留在托盘。
pub const AUTOSTART_ARG: &str = "--autostart";

/// 应用内更新后的重启会照原样带上启动参数；带着这个环境变量就当普通启动，显示窗口。
pub const RELAUNCH_ENV: &str = "HERMES_DESKTOP_RELAUNCH";

pub fn launched_at_login() -> bool {
    starts_hidden(
        std::env::args().skip(1),
        std::env::var_os(RELAUNCH_ENV).is_some(),
    )
}

fn starts_hidden(mut args: impl Iterator<Item = String>, relaunched: bool) -> bool {
    !relaunched && args.any(|arg| arg == AUTOSTART_ARG)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub enabled: bool,
    /// 当前运行方式不能设置自启时的原因，直接给用户看。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
}

pub fn status() -> AutostartStatus {
    match login_target() {
        Ok(target) => {
            let entry = platform::read().filter(|entry| entry.target == target);
            AutostartStatus {
                enabled: entry.as_ref().is_some_and(|entry| entry.active),
                // 用户在系统设置里关掉的，应用自己打不开，要说明去哪里开。
                unavailable: entry
                    .filter(|entry| cfg!(target_os = "macos") && !entry.active)
                    .map(|_| "已在“系统设置 → 通用 → 登录项与扩展”里关闭，请到那里重新打开".into()),
            }
        }
        Err(reason) => AutostartStatus {
            enabled: false,
            unavailable: Some(reason),
        },
    }
}

pub fn set_enabled(enabled: bool) -> Result<AutostartStatus, String> {
    if enabled {
        platform::write(&login_target()?)?;
    } else {
        platform::remove()?;
    }
    Ok(status())
}

/// 启动时调用：记录里的应用已经不在原处（用户移动或改名了）就换成现在的位置。
/// 指向另一份还在的应用、或者用户在系统里停用了的，不动。
pub fn refresh_moved_entry() {
    let Ok(target) = login_target() else { return };
    let Some(entry) = platform::read() else {
        return;
    };
    if !should_refresh(entry.active, &entry.target, &target, entry.target.exists()) {
        return;
    }
    match platform::write(&target) {
        Ok(()) => log::info!("autostart entry now points to {}", target.display()),
        Err(err) => log::warn!("failed to refresh the autostart entry: {}", err),
    }
}

fn should_refresh(active: bool, recorded: &Path, current: &Path, recorded_exists: bool) -> bool {
    active && recorded != current && !recorded_exists
}

struct Entry {
    target: PathBuf,
    active: bool,
}

/// 登录时要打开的东西：macOS 是 .app，Linux AppImage 是镜像文件，其余是可执行文件。
fn login_target() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| format!("找不到应用的位置：{err}"))?;
    resolve_target(&exe, std::env::var_os("APPIMAGE").map(PathBuf::from))
}

#[cfg(target_os = "macos")]
fn resolve_target(exe: &Path, _appimage: Option<PathBuf>) -> Result<PathBuf, String> {
    if exe
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
    {
        return Err("请先把应用移到“应用程序”等固定位置，重新打开后再设置".into());
    }
    exe.ancestors()
        .find(|path| path.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
        .ok_or_else(|| "开发版不支持开机自启".into())
}

#[cfg(not(target_os = "macos"))]
fn resolve_target(exe: &Path, appimage: Option<PathBuf>) -> Result<PathBuf, String> {
    Ok(appimage.unwrap_or_else(|| exe.to_path_buf()))
}

#[cfg(unix)]
fn remove_file(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("关闭开机自启失败：{err}"))
        }
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn write_file(path: &Path, content: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("找不到登录项目录")?;
    std::fs::create_dir_all(dir)
        .and_then(|()| std::fs::write(path, content))
        .map_err(|err| format!("设置开机自启失败：{err}"))
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{remove_file, write_file, Entry, AUTOSTART_ARG};
    use std::path::{Path, PathBuf};

    const LABEL: &str = crate::identity::APP_IDENTITY.autostart_label;
    const BUNDLE_ID: &str = crate::identity::APP_IDENTITY.app_identifier;

    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    /// 用户可以在「系统设置 → 登录项与扩展」里关掉它，plist 还在，但登录时不会运行。
    fn allowed_by_user(plist: &Path) -> bool {
        use objc2::{class, msg_send};
        use objc2_foundation::{NSString, NSURL};
        const REQUIRES_APPROVAL: isize = 2; // SMAppServiceStatusRequiresApproval
        let url = NSURL::fileURLWithPath(&NSString::from_str(&plist.to_string_lossy()));
        // SAFETY: +[SMAppService statusForLegacyURL:]（macOS 13 起；应用最低 14）收一个
        // NSURL，返回 NSInteger 枚举。
        let status: isize = unsafe { msg_send![class!(SMAppService), statusForLegacyURL: &*url] };
        status != REQUIRES_APPROVAL
    }

    fn file() -> Result<PathBuf, String> {
        dirs::home_dir()
            .map(|home| home.join(format!("Library/LaunchAgents/{LABEL}.plist")))
            .ok_or_else(|| "找不到用户目录".into())
    }

    pub(super) fn render(target: &Path) -> String {
        let app = target
            .to_string_lossy()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>AssociatedBundleIdentifiers</key>
  <string>{BUNDLE_ID}</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>RunAtLoad</key>
  <true/>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>-g</string>
    <string>-a</string>
    <string>{app}</string>
    <string>--args</string>
    <string>{AUTOSTART_ARG}</string>
  </array>
</dict>
</plist>
"#
        )
    }

    /// 只认自己写的格式：取 `-a` 后面那一项。
    pub(super) fn parse(content: &str) -> Option<PathBuf> {
        let rest = content.split("<string>-a</string>").nth(1)?;
        let app = rest.split("<string>").nth(1)?.split("</string>").next()?;
        Some(PathBuf::from(
            app.replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&amp;", "&"),
        ))
    }

    pub(super) fn read() -> Option<Entry> {
        let content = std::fs::read_to_string(file().ok()?).ok()?;
        Some(Entry {
            target: parse(&content)?,
            active: allowed_by_user(&file().ok()?),
        })
    }

    pub(super) fn write(target: &Path) -> Result<(), String> {
        write_file(&file()?, &render(target))
    }

    pub(super) fn remove() -> Result<(), String> {
        remove_file(&file()?)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    use super::{remove_file, write_file, Entry, AUTOSTART_ARG};
    use std::path::{Path, PathBuf};

    fn file() -> Result<PathBuf, String> {
        dirs::config_dir()
            .map(|dir| {
                dir.join("autostart")
                    .join(crate::identity::APP_IDENTITY.linux_autostart_file)
            })
            .ok_or_else(|| "找不到用户配置目录".into())
    }

    /// Desktop Entry 的 Exec 规则：整段加双引号，里面的 `"` `` ` `` `$` `\` 转义，`%` 写两遍；
    /// 字符串值本身还要再转义一次反斜杠。
    pub(super) fn render(target: &Path) -> String {
        let mut exec = String::new();
        for c in target.to_string_lossy().chars() {
            match c {
                '"' | '`' | '$' | '\\' => exec.extend(['\\', c]),
                '%' => exec.push_str("%%"),
                _ => exec.push(c),
            }
        }
        let exec = exec.replace('\\', "\\\\");
        format!(
            "[Desktop Entry]\nType=Application\nName={}\nExec=\"{exec}\" {AUTOSTART_ARG}\nTerminal=false\n", crate::identity::APP_IDENTITY.product_name
        )
    }

    pub(super) fn parse(content: &str) -> Option<PathBuf> {
        let exec = content
            .lines()
            .find_map(|line| line.strip_prefix("Exec="))?;
        let quoted = exec.strip_prefix('"')?.rsplit_once('"')?.0;
        let value = quoted.replace("\\\\", "\\");
        let mut path = String::new();
        let mut chars = value.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => path.extend(chars.next()),
                '%' => {
                    chars.next();
                    path.push('%');
                }
                _ => path.push(c),
            }
        }
        Some(PathBuf::from(path))
    }

    /// 桌面环境的「启动应用」里停用时写的标记。
    pub(super) fn is_active(content: &str) -> bool {
        !content
            .lines()
            .any(|line| line == "Hidden=true" || line == "X-GNOME-Autostart-enabled=false")
    }

    pub(super) fn read() -> Option<Entry> {
        let content = std::fs::read_to_string(file().ok()?).ok()?;
        Some(Entry {
            target: parse(&content)?,
            active: is_active(&content),
        })
    }

    pub(super) fn write(target: &Path) -> Result<(), String> {
        write_file(&file()?, &render(target))
    }

    pub(super) fn remove() -> Result<(), String> {
        remove_file(&file()?)
    }
}

#[cfg(windows)]
mod platform {
    use super::{Entry, AUTOSTART_ARG};
    use std::io::ErrorKind;
    use std::path::{Path, PathBuf};
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
    use winreg::RegKey;

    /// 卸载程序也按这个名字清理（installer/nsis/hooks.nsh）。
    const VALUE: &str = crate::identity::APP_IDENTITY.windows_run_value;
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    pub(super) fn render(target: &Path) -> String {
        format!("\"{}\" {AUTOSTART_ARG}", target.display())
    }

    pub(super) fn parse(command: &str) -> Option<PathBuf> {
        Some(PathBuf::from(command.strip_prefix('"')?.split_once('"')?.0))
    }

    /// 任务管理器停用后首字节是奇数；没有记录就是启用。
    pub(super) fn is_active(approved: Option<&[u8]>) -> bool {
        approved
            .and_then(|bytes| bytes.first())
            .is_none_or(|flag| flag % 2 == 0)
    }

    pub(super) fn read() -> Option<Entry> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let command: String = user
            .open_subkey_with_flags(RUN, KEY_READ)
            .ok()?
            .get_value(VALUE)
            .ok()?;
        let approved = user
            .open_subkey_with_flags(APPROVED, KEY_READ)
            .ok()
            .and_then(|key| key.get_raw_value(VALUE).ok());
        Some(Entry {
            target: parse(&command)?,
            active: is_active(approved.as_ref().map(|value| value.bytes.as_ref())),
        })
    }

    pub(super) fn write(target: &Path) -> Result<(), String> {
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey_with_flags(RUN, KEY_SET_VALUE)
            .map_err(|err| format!("设置开机自启失败：{err}"))?;
        key.set_value(VALUE, &render(target))
            .map_err(|err| format!("设置开机自启失败：{err}"))?;
        // 用户在应用里重新打开，就不再沿用任务管理器里的停用。
        delete(APPROVED).map_err(|err| format!("设置开机自启失败：{err}"))
    }

    pub(super) fn remove() -> Result<(), String> {
        delete(RUN)
            .and_then(|()| delete(APPROVED))
            .map_err(|err| format!("关闭开机自启失败：{err}"))
    }

    fn delete(path: &str) -> std::io::Result<()> {
        let result = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(path, KEY_SET_VALUE)
            .and_then(|key| key.delete_value(VALUE));
        match result {
            Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn written_entry_reads_back_the_same_target() {
        for path in [
            "/Applications/Hermes Agent CN Desktop.app",
            "/Users/me/A & B <1>/Hermes.app",
            "/opt/100% \"q\" $x `y` \\z/Hermes.AppImage",
        ] {
            if cfg!(windows) && path.contains('"') {
                continue; // Windows 路径里不会有引号
            }
            let entry = platform::render(Path::new(path));
            assert!(entry.contains(AUTOSTART_ARG));
            assert_eq!(
                platform::parse(&entry),
                Some(PathBuf::from(path)),
                "{entry}"
            );
        }
        assert_eq!(platform::parse("别的程序写的内容"), None);
    }

    #[test]
    fn refreshes_only_an_active_entry_whose_app_is_gone() {
        let (old, new) = (Path::new("/old"), Path::new("/new"));
        assert!(should_refresh(true, old, new, false));
        assert!(!should_refresh(true, old, new, true), "另一份应用还在");
        assert!(!should_refresh(true, new, new, false));
        assert!(!should_refresh(false, old, new, false), "用户停用了");
    }

    #[test]
    fn restart_after_update_shows_the_window() {
        let login = || ["--autostart".to_string()].into_iter();
        assert!(starts_hidden(login(), false));
        assert!(!starts_hidden(login(), true));
        assert!(!starts_hidden(std::iter::empty(), false));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_target_is_the_app_bundle_at_a_stable_place() {
        let exe = Path::new("/Applications/Hermes.app/Contents/MacOS/hermes");
        assert_eq!(
            resolve_target(exe, None),
            Ok(PathBuf::from("/Applications/Hermes.app"))
        );
        assert!(resolve_target(Path::new("/src/target/debug/hermes"), None).is_err());
        let moved = "/private/var/folders/x/AppTranslocation/1/d/Hermes.app/Contents/MacOS/hermes";
        assert!(resolve_target(Path::new(moved), None).is_err());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn appimage_is_preferred_over_its_mounted_binary() {
        let exe = Path::new("/tmp/.mount_x/hermes");
        let image = PathBuf::from("/home/me/Hermes.AppImage");
        assert_eq!(resolve_target(exe, Some(image.clone())), Ok(image));
        assert_eq!(resolve_target(exe, None), Ok(exe.to_path_buf()));
    }

    #[cfg(windows)]
    #[test]
    fn task_manager_switch_is_respected() {
        assert!(platform::is_active(None));
        assert!(platform::is_active(Some(&[2, 0, 0])));
        assert!(!platform::is_active(Some(&[3, 0, 0])));
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn desktop_environment_switch_is_respected() {
        let entry = platform::render(Path::new("/opt/hermes"));
        assert!(platform::is_active(&entry));
        assert!(!platform::is_active(&format!("{entry}Hidden=true\n")));
    }
}
