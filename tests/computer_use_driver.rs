// Compile the same installer with loopback HTTP enabled only in this test crate.
// Neither IPC nor the production crate accepts caller-selected URLs, hashes or paths.
#[path = "../src/commands/computer_use/archive.rs"]
mod archive;
#[path = "../src/commands/computer_use/catalog.rs"]
mod catalog;
#[path = "../src/commands/computer_use/download.rs"]
mod download;
#[path = "../src/commands/computer_use/install.rs"]
mod install;
use hermes_agent_cn::win_console;
use install::DriverPaths;

use catalog::{package, Package};
use flate2::{write::GzEncoder, Compression};
use pretty_assertions::assert_eq;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Write},
    sync::Mutex,
};
use tempfile::tempdir;
use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};
use zip::write::SimpleFileOptions;

fn tarball(entries: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
    for &(path, data, target) in entries {
        let mut h = tar::Header::new_gnu();
        h.set_size(data.len() as u64);
        h.set_mode(0o644);
        // The fixture includes unsafe names which a normal tar writer rejects.
        h.as_mut_bytes()[..path.len()].copy_from_slice(path.as_bytes());
        if !target.is_empty() {
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_link_name(target).unwrap();
        }
        h.set_cksum();
        tar.append(&h, data.as_bytes()).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

fn zipfile(name: &str, link: bool) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    zip.start_file("cua-driver.exe", options).unwrap();
    zip.write_all(b"driver").unwrap();
    if link {
        zip.add_symlink(name, "../outside", options).unwrap();
    } else {
        zip.start_file(name, options).unwrap();
        zip.write_all(b"helper").unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn pins_and_mirrors_are_scoped_to_community_builds() {
    for (os, cpu, size) in [
        ("darwin", "x64", 69_444_196),
        ("darwin", "arm64", 69_444_196),
        ("win32", "x64", 32_339_205),
        ("win32", "arm64", 30_205_278),
        ("linux", "x64", 30_050_882),
        ("linux", "arm64", 27_947_119),
    ] {
        let isolated = package(os, cpu, false, Some("https://mirror.example")).unwrap();
        assert!(isolated.mirror_url.is_none());
        assert_eq!(isolated.package_size_bytes, size);
        assert_eq!(isolated.expected_sha256.len(), 64);
        assert!(isolated.upstream_url.ends_with(&isolated.asset_name));
        let packaged = package(os, cpu, true, None).unwrap();
        assert!(packaged.mirror_url.unwrap().ends_with(&isolated.asset_name));
    }
    for disabled in [
        "off",
        "0",
        "NONE",
        "http://mirror.example",
        "https://u:p@host.example/",
    ] {
        assert!(package("linux", "x64", true, Some(disabled))
            .unwrap()
            .mirror_url
            .is_none());
    }
    assert!(package("linux", "mips", true, None).is_err());
    assert!(
        package("linux", "x64", true, Some("https://mirror.example/path/"))
            .unwrap()
            .mirror_url
            .unwrap()
            .starts_with("https://mirror.example/path/cua-")
    );
}

#[test]
fn rejects_tar_and_zip_traversal_and_link_writes() {
    let base = tempdir().unwrap();
    let tar = package("linux", "x64", false, None).unwrap();
    let zip = package("win32", "x64", false, None).unwrap();
    for (i, bad) in [
        "../outside",
        "/outside",
        "x/../../outside",
        r"..\outside",
        "C:/outside",
        "x/../outside",
        "dir:stream",
        "aux.txt",
    ]
    .iter()
    .enumerate()
    {
        let bytes = tarball(&[("cua-driver", "driver", ""), (bad, "bad", "")]);
        assert!(
            archive::extract(&bytes, &base.path().join(format!("tar{i}")), &tar).is_err(),
            "{bad}"
        );
        assert!(
            archive::extract(
                &zipfile(bad, false),
                &base.path().join(format!("zip{i}")),
                &zip
            )
            .is_err(),
            "{bad}"
        );
    }
    assert!(archive::extract(&zipfile("link", true), &base.path().join("link"), &zip).is_err());
    assert!(!base.path().join("outside").exists());
    let root =
        archive::extract(&zipfile("helper.exe", false), &base.path().join("ok"), &zip).unwrap();
    assert_eq!(fs::read(root.join("helper.exe")).unwrap(), b"helper");
}

#[cfg(unix)]
#[test]
fn retains_internal_app_links_only_after_flattening() {
    let base = tempdir().unwrap();
    let mac = package("darwin", "arm64", true, None).unwrap();
    let bin = ("pkg/CuaDriver.app/Contents/MacOS/cua-driver", "data", "");
    let link = "pkg/CuaDriver.app/Contents/Resources/link";
    let bytes = tarball(&[
        (link, "", "../MacOS/cua-driver"),
        bin,
        ("pkg/sdk/header", "sdk", ""),
    ]);
    let root = archive::extract(&bytes, &base.path().join("ok"), &mac).unwrap();
    let relative = root.join("CuaDriver.app/Contents/Resources/link");
    assert_eq!(
        fs::read_link(&relative).unwrap(),
        std::path::Path::new("../MacOS/cua-driver")
    );
    assert_eq!(fs::read(relative).unwrap(), b"data");
    assert!(!root.join("sdk").exists());
    for (i, target) in [
        "../../../outside",
        "../../../../outside",
        "/tmp",
        r"C:\Windows",
    ]
    .iter()
    .enumerate()
    {
        let bytes = tarball(&[bin, (link, "", target)]);
        assert!(archive::extract(&bytes, &base.path().join(format!("attack{i}")), &mac).is_err());
    }
    let bytes = tarball(&[
        bin,
        (link, "", "../MacOS"),
        ("pkg/CuaDriver.app/Contents/Resources/link/bad", "bad", ""),
    ]);
    assert!(archive::extract(&bytes, &base.path().join("pivot"), &mac).is_err());
}

fn mock_package(server: &MockServer, bytes: &[u8]) -> Package {
    let mut pkg = package("linux", "x64", true, None).unwrap();
    pkg.mirror_url = Some(format!("{}/mirror", server.uri()));
    pkg.upstream_url = format!("{}/github", server.uri());
    pkg.expected_sha256 = format!("{:x}", Sha256::digest(bytes));
    pkg.package_size_bytes = bytes.len() as u64;
    pkg
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
}

#[tokio::test]
#[serial_test::serial]
async fn rejects_two_bad_hashes_before_extraction_and_keeps_current() {
    let server = MockServer::start().await;
    let data = tarball(&[("cua-driver", "do not execute", "")]);
    let mut pkg = mock_package(&server, &data);
    pkg.expected_sha256 = "0".repeat(64);
    Mock::given(wiremock::matchers::method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(data))
        .expect(2)
        .mount(&server)
        .await;
    let dir = tempdir().unwrap();
    fs::create_dir(dir.path().join("current")).unwrap();
    let existing = dir.path().join("current/cua-driver");
    fs::write(&existing, "old").unwrap();
    let events = Mutex::new(Vec::new());
    let err = install::install(&client(), &pkg, &DriverPaths::new(dir.path()), true, |ev| {
        events.lock().unwrap().push(ev.clone())
    })
    .await
    .unwrap_err();
    assert!(err.contains("SHA-256"));
    let events = events.into_inner().unwrap();
    assert!(!events.iter().any(|e| e.stage == "extracting"));
    assert_eq!(events.last().unwrap().source, "github");
    assert_eq!(events.last().unwrap().stage, "error");
    assert_eq!(fs::read(existing).unwrap(), b"old");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[cfg(unix)]
#[tokio::test]
#[serial_test::serial]
async fn falls_back_after_http_or_digest_failure_and_probes_scrubbed_binary() {
    use std::os::unix::fs::PermissionsExt;
    let script = "#!/bin/sh\n[ \"$1\" = --version ] && [ \"$CUA_DRIVER_RS_TELEMETRY_ENABLED\" = 0 ] && [ -z \"$H290_TEST_API_KEY\" ] || exit 1\necho 'cua-driver 0.52.0'\n";
    let data = tarball(&[("pkg/cua-driver", script, ""), ("pkg/sdk/a", "x", "")]);
    for response in [
        ResponseTemplate::new(503),
        ResponseTemplate::new(200).set_body_bytes(vec![0u8; data.len()]),
    ] {
        let server = MockServer::start().await;
        Mock::given(path("/mirror"))
            .respond_with(response)
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path("/github"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(data.clone()))
            .expect(1)
            .mount(&server)
            .await;
        let dir = tempdir().unwrap();
        let events = Mutex::new(Vec::new());
        let pkg = mock_package(&server, &data);
        std::env::set_var("H290_TEST_API_KEY", "test-only");
        let result = install::install(&client(), &pkg, &DriverPaths::new(dir.path()), false, |e| {
            events.lock().unwrap().push(e.clone())
        })
        .await;
        std::env::remove_var("H290_TEST_API_KEY");
        let installed = result.unwrap();
        assert_eq!(installed.source, "github");
        assert!(installed.sha256_verified && installed.ok);
        assert_eq!(
            fs::metadata(installed.binary_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o755
        );
        assert!(!dir.path().join("current/sdk").exists());
        let events = events.into_inner().unwrap();
        assert_eq!(events[0].source, "mirror");
        let mut stages = events
            .iter()
            .filter(|e| e.source == "github")
            .map(|e| e.stage)
            .collect::<Vec<_>>();
        stages.dedup();
        assert_eq!(
            stages,
            vec!["downloading", "verifying", "extracting", "checking", "done"]
        );
    }
}

#[cfg(unix)]
#[tokio::test]
#[serial_test::serial]
async fn bad_version_rolls_back_and_uninstall_stays_in_its_own_tree() {
    use std::os::unix::fs::symlink;
    let base = tempdir().unwrap();
    let root = base.path().join("cua-driver");
    let external = base.path().join("other");
    fs::create_dir_all(external.join("current")).unwrap();
    fs::write(external.join("current/keep"), "keep").unwrap();
    symlink(&external, &root).unwrap();
    assert!(install::uninstall(&DriverPaths::new(&root)).is_err());
    fs::remove_file(&root).unwrap();
    fs::create_dir_all(root.join("current")).unwrap();
    fs::write(root.join("current/cua-driver"), "old").unwrap();
    let bytes = tarball(&[("cua-driver", "#!/bin/sh\necho 'cua-driver 0.52.01'\n", "")]);
    let server = MockServer::start().await;
    Mock::given(path("/mirror"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes.clone()))
        .expect(1)
        .mount(&server)
        .await;
    let pkg = mock_package(&server, &bytes);
    assert!(
        install::install(&client(), &pkg, &DriverPaths::new(&root), true, |_| {})
            .await
            .is_err()
    );
    assert_eq!(fs::read(root.join("current/cua-driver")).unwrap(), b"old");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    fs::create_dir(root.join(".staging-old")).unwrap();
    symlink(&external, root.join("current/link")).unwrap();
    fs::write(root.join("other"), "keep").unwrap();
    assert!(install::uninstall(&DriverPaths::new(&root)).unwrap());
    assert!(!install::uninstall(&DriverPaths::new(&root)).unwrap());
    assert!(!root.join(".staging-old").exists());
    assert!(root.join("other").exists());
    assert!(external.join("current/keep").is_file());
}

#[tokio::test]
async fn follows_five_redirects_but_rejects_a_sixth_and_insecure_origins() {
    let server = MockServer::start().await;
    let bytes = b"pinned";
    for i in 0..6 {
        Mock::given(path(format!("/{i}")))
            .respond_with(
                ResponseTemplate::new(302).insert_header("Location", format!("/{}", i + 1)),
            )
            .mount(&server)
            .await;
    }
    Mock::given(path("/6"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes))
        .expect(1)
        .mount(&server)
        .await;
    let mut pkg = mock_package(&server, bytes);
    pkg.mirror_url = None;
    for start in [0, 1] {
        pkg.upstream_url = format!("{}/{start}", server.uri());
        let result =
            download::fetch(&client(), &pkg, &mut download::Progress::new(&pkg), &|_| {}).await;
        assert_eq!(result.is_ok(), start == 1);
    }
    for raw in [
        "http://cnb.cool/path",
        "file:///tmp/cua",
        "https://user:secret@cnb.cool/",
    ] {
        assert!(!catalog::allowed_url(&raw.parse().unwrap(), false));
    }
    assert!(!catalog::allowed_url(
        &"https://asset.cnb.cool/file".parse().unwrap(),
        true
    ));
}

#[tokio::test]
#[serial_test::serial]
async fn mutations_are_exclusive_even_while_awaiting_a_download() {
    let server = MockServer::start().await;
    let dir = tempdir().unwrap();
    let mut pkg = mock_package(&server, b"bad");
    pkg.mirror_url = None;
    Mock::given(path("/github"))
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&server)
        .await;
    let client = client();
    let paths = DriverPaths::new(dir.path());
    let (a, b) = tokio::join!(biased;
        install::install(&client,&pkg,&paths,false,|_|{}),
        async {
            assert!(install::uninstall(&paths).is_err());
            install::install(&client,&pkg,&paths,true,|_|{}).await
        }
    );
    assert!(a.unwrap_err().contains("503"));
    assert!(b.unwrap_err().contains("稍后"));
    assert!(!install::uninstall(&paths).unwrap());
}

#[cfg(target_os = "macos")]
mod macos_driver {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::path::Path;

    const VERSION: &str = "#!/bin/sh\n[ \"$CUA_DRIVER_RS_TELEMETRY_ENABLED\" = 0 ] || exit 1\ncase \"$*\" in\n--version) echo 'cua-driver 0.52.0';;\n'doctor --fix') echo '[ok  ] duplicate copies: unregistered 1 other copy; macOS will now only use CuaDriver.app';;\n*) exit 2;;\nesac\n";

    fn paths(tmp: &Path) -> DriverPaths {
        let applications_dir = tmp.join("Applications");
        fs::create_dir(&applications_dir).unwrap();
        DriverPaths {
            root: tmp.join("app data/cua-driver"),
            applications_dir,
        }
    }

    fn executable(path: &Path, script: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    async fn fixture(server: &MockServer, script: &str, route: &str) -> Package {
        let mut pkg = package("darwin", "arm64", false, None).unwrap();
        let bytes = tarball(&[(pkg.binary, script, "")]);
        pkg.upstream_url = format!("{}{route}", server.uri());
        pkg.expected_sha256 = format!("{:x}", Sha256::digest(&bytes));
        pkg.package_size_bytes = bytes.len() as u64;
        Mock::given(path(route))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes))
            .mount(server)
            .await;
        pkg
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn installs_replaces_rolls_back_and_removes_only_the_receipted_app() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let server = MockServer::start().await;
        let pkg = fixture(&server, VERSION, "/ok").await;
        let app = paths.applications_dir.join("CuaDriver.app");
        let binary = paths.applications_dir.join(pkg.binary);
        let receipt = paths.root.join("managed-applications.json");
        let initial = paths.resolve(&pkg);
        assert_eq!(initial.managed_binary_path, binary);
        assert_eq!(initial.app_bundle_path, None);
        assert!(!initial.in_applications_dir && !initial.needs_applications_install);
        let installed = install::install(&client(), &pkg, &paths, false, |_| {})
            .await
            .unwrap();
        assert_eq!(installed.binary_path, binary);
        assert!(fs::symlink_metadata(&app).unwrap().is_dir());
        let info = paths.resolve(&pkg);
        assert_eq!(info.app_bundle_path, Some(app.clone()));
        assert!(info.installed_by_desktop && info.in_applications_dir);
        let data = fs::read(&receipt).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(json["app_bundle_path"], app.to_str().unwrap());
        assert_eq!(json["installed_by_desktop"], true);
        assert_eq!(json["version"], pkg.version);
        assert_eq!(json["expected_sha256"], pkg.expected_sha256);
        fs::write(app.join("old"), "previous").unwrap();
        let bad = fixture(&server, "#!/bin/sh\necho '0.52.01'\n", "/bad").await;
        let err = install::install(&client(), &bad, &paths, true, |_| {})
            .await
            .unwrap_err();
        assert!(err.contains("版本检查"), "{err}");
        assert_eq!(fs::read(&receipt).unwrap(), data);
        assert!(app.join("old").exists());
        let old = paths.root.join("current").join(pkg.binary);
        executable(&old, VERSION);
        install::install(&client(), &pkg, &paths, true, |_| {})
            .await
            .unwrap();
        assert!(!app.join("old").exists() && !old.exists());
        assert_eq!(fs::read_to_string(binary).unwrap(), VERSION);
        assert!(install::uninstall(&paths).unwrap());
        assert!(!receipt.exists() && !app.exists());
        assert!(!install::uninstall(&paths).unwrap());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn prepare_migrates_without_network_preserves_internal_links_and_is_idempotent() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let pkg = package("darwin", "arm64", false, None).unwrap();
        let old = paths.root.join("current").join(pkg.binary);
        executable(&old, VERSION);
        symlink("cua-driver", old.with_file_name("helper")).unwrap();
        let before = paths.resolve(&pkg);
        assert_eq!(before.managed_binary_path, old);
        assert_eq!(
            before.app_bundle_path,
            Some(paths.root.join("current/CuaDriver.app"))
        );
        assert!(before.needs_applications_install && !before.in_applications_dir);
        let first = paths.prepare(&pkg).await.unwrap();
        assert!(first.migrated_from_legacy && first.stale_duplicates_cleaned);
        assert_eq!(first.binary_path, paths.applications_dir.join(pkg.binary));
        assert_eq!(
            first.app_bundle_path,
            paths.applications_dir.join("CuaDriver.app")
        );
        assert!(first.binary_path.with_file_name("helper").is_symlink());
        assert!(!old.exists());
        assert!(paths.resolve(&pkg).installed_by_desktop);
        let again = paths.prepare(&pkg).await.unwrap();
        assert!(!again.migrated_from_legacy);
        assert_eq!(again.binary_path, first.binary_path);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn unmanaged_and_manually_replaced_bundles_are_never_claimed_or_deleted() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let server = MockServer::start().await;
        let pkg = fixture(&server, VERSION, "/ok").await;
        let binary = paths.applications_dir.join(pkg.binary);
        let app = paths.applications_dir.join("CuaDriver.app");
        let receipt = paths.root.join("managed-applications.json");
        executable(&binary, VERSION);
        assert!(!paths.prepare(&pkg).await.unwrap().migrated_from_legacy);
        assert!(!paths.resolve(&pkg).installed_by_desktop);
        assert!(!install::uninstall(&paths).unwrap());
        assert!(install::install(&client(), &pkg, &paths, true, |_| {})
            .await
            .is_err());
        assert!(binary.exists() && !receipt.exists());
        fs::rename(&app, tmp.path().join("manual")).unwrap();
        install::install(&client(), &pkg, &paths, false, |_| {})
            .await
            .unwrap();
        fs::rename(&app, tmp.path().join("managed")).unwrap();
        fs::rename(tmp.path().join("manual"), &app).unwrap();
        fs::create_dir_all(paths.root.join(".staging-old")).unwrap();
        fs::create_dir_all(paths.root.join("current")).unwrap();
        assert!(!paths.resolve(&pkg).installed_by_desktop);
        assert!(install::uninstall(&paths).unwrap());
        assert!(binary.is_file());
        assert!(!paths.root.join(".staging-old").exists());
        assert!(!paths.root.join("current").exists());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn unwritable_applications_falls_back_and_prepare_suggests_finder() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        fs::set_permissions(&paths.applications_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let server = MockServer::start().await;
        let pkg = fixture(&server, VERSION, "/ok").await;
        let old = paths.root.join("current").join(pkg.binary);
        assert_eq!(paths.resolve(&pkg).managed_binary_path, old);
        let result = install::install(&client(), &pkg, &paths, false, |_| {})
            .await
            .unwrap();
        assert_eq!(result.binary_path, old);
        assert!(paths.resolve(&pkg).needs_applications_install);
        let err = paths.prepare(&pkg).await.err().unwrap();
        assert!(
            err.contains("访达") && err.contains("/Applications"),
            "{err}"
        );
        assert!(old.is_file());
        assert!(!paths.root.join("managed-applications.json").exists());
        fs::set_permissions(&paths.applications_dir, fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn redirected_paths_and_failed_migrations_leave_existing_files_alone() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let pkg = package("darwin", "arm64", false, None).unwrap();
        let app = paths.applications_dir.join("CuaDriver.app");
        let old = paths.root.join("current").join(pkg.binary);
        executable(&old, "#!/bin/sh\nexit 1\n");
        assert!(paths.prepare(&pkg).await.is_err());
        assert!(old.is_file() && !app.exists());
        executable(&old, VERSION);
        symlink(tmp.path(), old.with_file_name("outside")).unwrap();
        assert!(paths.prepare(&pkg).await.is_err());
        assert!(!app.exists());
        fs::remove_file(old.with_file_name("outside")).unwrap();
        symlink(paths.root.join("current/CuaDriver.app"), &app).unwrap();
        assert!(!paths.resolve(&pkg).in_applications_dir);
        assert!(paths.prepare(&pkg).await.is_err());
        assert!(old.is_file());
        fs::remove_file(&app).unwrap();
        fs::create_dir(paths.root.join("managed-applications.json")).unwrap();
        assert!(paths.prepare(&pkg).await.is_err());
        assert!(old.exists() && !app.exists());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn finder_registration_and_tcc_use_only_fixed_arguments() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let pkg = package("darwin", "arm64", false, None).unwrap();
        let tools = paths.root.join("test-tools");
        let calls = tools.join("calls");
        for name in ["lsregister", "open", "tccutil"] {
            executable(
                &tools.join(name),
                r#"#!/bin/sh
[ "$CUA_DRIVER_RS_TELEMETRY_ENABLED" = 0 ] || exit 1
printf '%s|%s|%s\n' "${0##*/}" "$#" "$*" >> "${0%/*}/calls"
"#,
            );
        }
        assert_eq!(
            paths.reveal(&pkg).await.unwrap_err(),
            "未找到已安装的 CuaDriver.app"
        );
        let legacy = paths.root.join("current/CuaDriver.app");
        let app = paths.applications_dir.join("CuaDriver.app");
        executable(&paths.root.join("current").join(pkg.binary), VERSION);
        assert_eq!(paths.reveal(&pkg).await.unwrap(), legacy);
        paths.prepare(&pkg).await.unwrap();
        assert_eq!(paths.reveal(&pkg).await.unwrap(), app);
        assert!(paths.reset_permissions(&pkg).await.unwrap());
        assert_eq!(fs::read_to_string(&calls).unwrap(), format!(
            "open|2|-R {}\nlsregister|2|-f {}\nopen|2|-R {}\ntccutil|3|reset Accessibility com.trycua.driver\ntccutil|3|reset ScreenCapture com.trycua.driver\n",
            legacy.display(), app.display(), app.display()
        ));
        executable(
            &tools.join("tccutil"),
            "#!/bin/sh\n[ \"$2\" = Accessibility ] || { echo 'test failure' >&2; exit 2; }\n",
        );
        let err = paths.reset_permissions(&pkg).await.unwrap_err();
        assert!(
            err.contains("ScreenCapture") && err.contains("test failure"),
            "{err}"
        );
        executable(
            &paths.applications_dir.join(pkg.binary),
            "#!/bin/sh\nexit 1\n",
        );
        assert!(!paths.prepare(&pkg).await.unwrap().stale_duplicates_cleaned);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn unsafe_applications_directory_and_receipts_never_redirect_removal() {
        let tmp = tempdir().unwrap();
        let paths = paths(tmp.path());
        let pkg = package("darwin", "arm64", false, None).unwrap();
        let outside = tmp.path().join("other");
        let binary = outside.join(pkg.binary);
        executable(&binary, VERSION);
        fs::remove_dir(&paths.applications_dir).unwrap();
        symlink(&outside, &paths.applications_dir).unwrap();
        assert_eq!(paths.resolve(&pkg).app_bundle_path, None);
        assert!(paths.reveal(&pkg).await.is_err());
        executable(&paths.root.join("current").join(pkg.binary), VERSION);
        assert!(paths.prepare(&pkg).await.is_err());
        assert!(binary.exists());
        fs::remove_file(&paths.applications_dir).unwrap();
        fs::create_dir(&paths.applications_dir).unwrap();
        paths.prepare(&pkg).await.unwrap();
        let receipt = paths.root.join("managed-applications.json");
        let fake = tmp.path().join("receipt");
        fs::rename(&receipt, &fake).unwrap();
        symlink(&fake, &receipt).unwrap();
        assert!(!paths.resolve(&pkg).installed_by_desktop);
        install::uninstall(&paths).unwrap();
        assert!(paths.applications_dir.join(pkg.binary).exists());
        fs::remove_file(&receipt).unwrap();
        let mut forged: serde_json::Value =
            serde_json::from_slice(&fs::read(&fake).unwrap()).unwrap();
        forged["app_bundle_path"] = serde_json::json!(outside.join("CuaDriver.app"));
        fs::write(receipt, forged.to_string()).unwrap();
        assert!(!install::uninstall(&paths).unwrap());
        assert!(binary.exists() && paths.applications_dir.join(pkg.binary).exists());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn replacement_during_smoke_check_is_neither_claimed_nor_rolled_back() {
        for replacement in [VERSION, "#!/bin/sh\nexit 1\n"] {
            let tmp = tempdir().unwrap();
            let paths = paths(tmp.path());
            let server = MockServer::start().await;
            let pkg = fixture(&server, VERSION, "/ok").await;
            let app = paths.applications_dir.join("CuaDriver.app");
            let binary = paths.applications_dir.join(pkg.binary);
            let result = install::install(&client(), &pkg, &paths, false, |event| {
                if event.stage == "checking" {
                    fs::rename(&app, tmp.path().join("first")).unwrap();
                    executable(&binary, replacement);
                }
            })
            .await;
            assert!(result.is_err());
            assert!(!paths.resolve(&pkg).installed_by_desktop);
            assert!(!install::uninstall(&paths).unwrap());
            assert_eq!(fs::read_to_string(binary).unwrap(), replacement);
        }
    }
}
