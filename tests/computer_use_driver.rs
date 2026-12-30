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
    let err = install::install(&client(), &pkg, dir.path(), true, |ev| {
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
        let result = install::install(&client(), &pkg, dir.path(), false, |e| {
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
    assert!(install::uninstall(&root).is_err());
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
    assert!(install::install(&client(), &pkg, &root, true, |_| {})
        .await
        .is_err());
    assert_eq!(fs::read(root.join("current/cua-driver")).unwrap(), b"old");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    fs::create_dir(root.join(".staging-old")).unwrap();
    symlink(&external, root.join("current/link")).unwrap();
    fs::write(root.join("other"), "keep").unwrap();
    assert!(install::uninstall(&root).unwrap());
    assert!(!install::uninstall(&root).unwrap());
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
    let (a, b) = tokio::join!(biased;
        install::install(&client,&pkg,dir.path(),false,|_|{}),
        async {
            assert!(install::uninstall(dir.path()).is_err());
            install::install(&client,&pkg,dir.path(),true,|_|{}).await
        }
    );
    assert!(a.unwrap_err().contains("503"));
    assert!(b.unwrap_err().contains("稍后"));
    assert!(!install::uninstall(dir.path()).unwrap());
}
