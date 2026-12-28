#!/usr/bin/env python3
"""Run the Core shipped inside a final desktop package without touching user data."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import signal
import subprocess
import tempfile
import time
from http.client import HTTPConnection
from urllib.parse import urlsplit


def sha256(file):
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def exactly_one(paths, label):
    found = list(paths)
    if len(found) != 1:
        raise RuntimeError(f"{label}: expected one path, found {len(found)}")
    return found[0]


def check_managed_core(binary, env, log, version):
    match = re.fullmatch(r"(?:runtime-v)?(\d+)\.(\d+)\.(\d+)-cn\.(\d+)", version)
    if not match or tuple(map(int, match.groups())) < (1, 0, 3, 15):
        raise RuntimeError("packaged Core requires runtime-v1.0.3-cn.15 or newer")
    probe = subprocess.run(
        [str(binary), "gateway", "tickets", "--probe"], cwd=binary.parent, env=env,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log, check=True, timeout=30,
    )
    caps = json.loads(probe.stdout)
    required = {"host_state_isolation_v1", "kanban_dispatch_freeze_v1"}
    purposes = {"interactive", "native-http", "native-profile-create", "native-profile-registry"}
    if (caps.get("protocol") != 1 or caps.get("managed_lifecycle_revision", 0) < 1
            or not required.issubset(caps.get("managed_capabilities", []))
            or not purposes.issubset(caps.get("purposes", []))):
        raise RuntimeError("packaged Core lacks managed lifecycle v1")


def ready_tickets(process, binary, env, log, timeout):
    deadline = time.monotonic() + timeout
    requests = "".join(json.dumps({"id": i, "purpose": "native-http"}) + "\n" for i in (1, 2))
    while (remaining := deadline - time.monotonic()) > 0:
        if process.poll() is not None:
            raise RuntimeError(f"packaged Core exited before ready: {process.returncode}")
        bridge = subprocess.run(
            [str(binary), "gateway", "tickets", "--serve"], cwd=binary.parent, env=env,
            input=requests, text=True, stdout=subprocess.PIPE, stderr=log, timeout=remaining,
        )
        if bridge.returncode:
            time.sleep(0.5)
            continue
        hello, *replies = map(json.loads, bridge.stdout.splitlines())
        if hello.get("type") != "hello" or hello.get("protocol") != 1:
            raise RuntimeError("invalid Core ticket handshake")
        endpoint = urlsplit(hello["endpoint"]["api_origin"])
        if (endpoint.scheme != "http" or endpoint.hostname not in ("127.0.0.1", "::1")
                or not endpoint.port or endpoint.username or endpoint.password):
            raise RuntimeError("expected a loopback Core endpoint")
        if len(replies) == 2 and all(
                r.get("ok") and r.get("id") == i and r.get("ticket") for i, r in enumerate(replies, 1)):
            return endpoint, [r["ticket"] for r in replies]
        time.sleep(0.5)
    raise RuntimeError("packaged Core readiness timed out")


def smoke(args):
    app_root = args.app_root.resolve()
    archive_name = f"hermes-agent-cn-runtime-{args.platform}-{args.arch}.zip"
    archive = exactly_one(app_root.rglob(archive_name), "packaged runtime archive")
    manifest = json.loads((archive.parent / f"stable-{args.platform}-{args.arch}.json").read_text())
    if manifest["schemaVersion"] != 2:
        raise RuntimeError("packaged runtime schema must remain 2")
    archive_hash = sha256(archive)
    if archive_hash != manifest["sha256"]:
        raise RuntimeError("packaged runtime bytes do not match the bundled manifest")
    web_dist = archive.parent.parent / "dashboard" / "web_dist"
    if not (web_dist / "index.html").is_file():
        raise RuntimeError("final package has no dashboard web_dist/index.html")
    report = {
        "ok": False,
        "platform": platform.platform(),
        "machine": platform.machine(),
        "appRoot": str(app_root),
        "archive": str(archive),
        "archiveSha256": archive_hash,
        "runtimeVersion": manifest["runtimeVersion"],
        "coreSha": manifest["sourceCommit"],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    log_path = args.output.with_suffix(".log")
    started = time.monotonic()
    try:
        with tempfile.TemporaryDirectory(prefix="hermes-release-smoke-") as temp:
            temp_root = Path(temp)
            # Native unzip preserves executable modes and framework symlinks.
            subprocess.run(["unzip", "-q", str(archive), "-d", str(temp_root / "runtime")], check=True)
            names = {archive_name[:-4], "hermes-agent-cn-runtime"}
            binary = exactly_one(
                (p for p in (temp_root / "runtime").rglob("hermes-agent-cn-runtime*")
                 if p.is_file() and p.name in names), "packaged Core executable",
            )
            hermes_home = temp_root / "hermes-home"
            hermes_home.mkdir()
            env = {
                **os.environ,
                "HERMES_HOME": str(hermes_home),
                "HERMES_DESKTOP": "1",
                "HERMES_DESKTOP_MANAGED": "1",
                "HERMES_GATEWAY_RUNTIME_DIR": str(temp_root / "gateway-runtime"),
                "HERMES_GATEWAY_LOCK_DIR": str(temp_root / "gateway-locks"),
                "GATEWAY_MULTIPLEX_PROFILES": "1",
                "HERMES_NONINTERACTIVE": "1",
                "HERMES_DISABLE_LAZY_INSTALLS": "1",
                "HERMES_WEB_DIST": str(web_dist),
            }
            for name in ("PYTHONHOME", "PYTHONPATH", "HERMES_YOLO_MODE", "HERMES_DASHBOARD_SESSION_TOKEN"):
                env.pop(name, None)
            with log_path.open("w") as log:
                check_managed_core(binary, env, log, manifest["runtimeVersion"])
                process = subprocess.Popen(
                    [str(binary), "--profile", "default", "gateway", "run"],
                    cwd=binary.parent, env=env, stdin=subprocess.DEVNULL,
                    stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
                )
                try:
                    origin, tickets = ready_tickets(process, binary, env, log, args.timeout)
                    for endpoint, ticket in zip(("health", "version"), tickets):
                        # Single-use credentials go directly to the local peer. No proxies or redirects.
                        connection = HTTPConnection(origin.hostname, origin.port, timeout=15)
                        try:
                            connection.request("GET", f"/api/{endpoint}", headers={"X-Hermes-Gateway-Ticket": ticket})
                            with connection.getresponse() as response:
                                if response.status != 200:
                                    raise RuntimeError(f"/{endpoint} returned {response.status}")
                                payload = json.load(response)
                        finally:
                            connection.close()
                        if payload.get("version") != manifest["kernelVersion"]:
                            raise RuntimeError(f"/{endpoint} version disagrees with packaged manifest")
                        if endpoint == "health" and payload.get("ok") is not True:
                            raise RuntimeError("packaged Core health probe failed")
                        report[endpoint] = payload
                    report["ok"] = True
                finally:
                    try:
                        os.killpg(process.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait(timeout=10)
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        report["durationSeconds"] = round(time.monotonic() - started, 2)
        args.output.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-root", type=Path, required=True)
    parser.add_argument("--platform", choices=("darwin", "linux"), required=True)
    parser.add_argument("--arch", choices=("arm64", "x64"), required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=180)
    smoke(parser.parse_args())
