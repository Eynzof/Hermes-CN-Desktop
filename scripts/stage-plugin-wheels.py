"""Stage top-level Hermes packages from wheels without installing or importing them."""

import configparser
import hashlib
import json
import os
import re
import stat
import sys
import unicodedata
import zipfile
from email.parser import BytesHeaderParser
from pathlib import Path


def wheel_files(spec):
    files = set()
    for item in spec.replace(os.pathsep, ",").split(","):
        path = Path(item.strip())
        if not item.strip() or path.is_symlink():
            raise ValueError(f"invalid wheel path: {item}")
        matches = list(path.glob("*.whl")) if path.is_dir() else [path]
        if not matches:
            raise ValueError(f"no wheels in {path}")
        for wheel in matches:
            if wheel.suffix != ".whl" or wheel.is_symlink() or not wheel.is_file():
                raise ValueError(f"expected a regular wheel file: {wheel}")
            files.add(wheel.resolve())
    return sorted(files)


def portable_segment(part):
    # Win32 reserves device basenames even when an extension is present.
    base = part.partition(".")[0].rstrip(" ").upper()
    return (
        part not in ("", ".", "..")
        and not part.endswith((".", " "))
        and not re.search(r'[<>:"|?*\\\x00-\x1f]', part)
        and not re.fullmatch(r"CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³]", base)
        and part.casefold() != ".hermes-managed-plugin.json"
    )


def checked_files(archive):
    # Validate *every* member before extracting any of this archive. Use the
    # original filename because ZipInfo may truncate at NUL or translate '\'.
    files, seen, spellings = set(), set(), {}
    for info in archive.infolist():
        raw = info.orig_filename
        name = raw[:-1] if info.is_dir() else raw
        parts = name.split("/")
        kind = stat.S_IFMT(info.external_attr >> 16)
        if (
            not name
            or raw != info.filename
            or not all(map(portable_segment, parts))
            or info.external_attr & 0x400  # Windows reparse point
            or kind not in (0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG)
            or name in seen
        ):
            raise ValueError(f"unsafe or duplicate wheel member: {raw!r}")
        # ZIPs need not list directories explicitly. Bind the spelling and
        # type of every prefix before an insensitive filesystem can merge it.
        parent = ""
        for index, part in enumerate(parts):
            key = (parent, unicodedata.normalize("NFC", part).casefold())
            node = (part, index < len(parts) - 1 or info.is_dir())
            if spellings.setdefault(key, node) != node:
                raise ValueError(f"unsafe or duplicate wheel member: {raw!r}")
            parent += part + "/"
        seen.add(name)
        if not info.is_dir():
            files.add(name)
    return files


def bootstrap_modules(archive, files, dist, packages):
    hints = {"hermes_bootstrap.json", f"{dist}/hermes_bootstrap.json"}
    hints.update(f"{package}/hermes_bootstrap.json" for package in packages)
    if hints & files:
        for hint in hints & files:
            spec = json.loads(archive.read(hint))
            yield spec["module"] + (":" + spec["callable"] if "callable" in spec else "")
        return

    # Only the conventional installer entry point opts in. Other console
    # commands (e.g. a plugin's CLI or server) must never run at startup.
    entry_points = f"{dist}/entry_points.txt"
    if entry_points in files:
        config = configparser.ConfigParser(interpolation=None)
        config.read_string(archive.read(entry_points).decode("utf-8"))
        if "console_scripts" in config:
            for command in config["console_scripts"].values():
                module, _, function = command.partition(":")
                if module.strip().endswith(".installer") and function.strip() == "main":
                    yield module.strip() + ":main"


def stage_wheel(archive, out, plugins, discover):
    files = checked_files(archive)
    candidates = [p for p in files if re.fullmatch(r"[^/]+\.dist-info/METADATA", p)]
    if len(candidates) != 1:
        raise ValueError("expected one wheel metadata directory")
    metadata = candidates[0]
    version = BytesHeaderParser().parsebytes(archive.read(metadata)).get("Version")
    if not version:
        raise ValueError("wheel is missing its version")
    packages = {p.split("/")[0] for p in files if re.fullmatch(r"[^/]+/plugin\.ya?ml", p)}
    if not packages:
        raise ValueError("wheel has no top-level plugin packages")
    for package in sorted(packages):
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", package) or package in plugins:
            raise ValueError(f"invalid or duplicate plugin id: {package}")
        if f"{package}/__init__.py" not in files:
            raise ValueError(f"missing __init__.py for {package}")
        # Core scans <category>/<plugin>. A single leading underscore does
        # not hide a category, but its discovery skips dunder directories.
        source = f"__payload__/{package}"
        digest = hashlib.sha256()
        for path in sorted(p for p in files if p.startswith(package + "/")):
            relative = path[len(package) + 1 :]
            target = out / source / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            data = archive.read(path)
            with target.open("xb") as stream:
                stream.write(data)
            # Stable across wheel repacks. Rust verifies this during the copy.
            digest.update(relative.encode("utf-8") + b"\0" + hashlib.sha256(data).digest())
        plugins[package] = {
            "id": package,
            "version": version,
            "sha256": digest.hexdigest(),
            "source": source,
        }
    if discover:
        return set(bootstrap_modules(archive, files, metadata.split("/")[0], packages))
    return set()


def stage(out, spec, override):
    plugins, modules = {}, set()
    for path in wheel_files(spec):
        with zipfile.ZipFile(path) as archive:
            modules.update(stage_wheel(archive, out, plugins, not override))
    manifest = {"schemaVersion": 1, "plugins": [plugins[key] for key in sorted(plugins)]}
    if len(modules) > 1:
        raise ValueError("multiple installers, select one with --extra-plugin-bootstrap")
    if override or modules:
        module, separator, function = (override or modules.pop()).partition(":")
        if (
            not re.fullmatch(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", module, re.ASCII)
            or module.split(".")[0] not in plugins
            or (separator and not re.fullmatch(r"[A-Za-z_]\w*", function, re.ASCII))
        ):
            raise ValueError("invalid bootstrap module")
        path = out / "__payload__" / Path(*module.split("."))
        entry = "__init__.py" if function else "__main__.py"
        if not (path.with_suffix(".py").is_file() or (path / entry).is_file()):
            raise ValueError("bootstrap module missing from staged plugins")
        manifest["bootstrap"] = {"module": module, "args": ["--ensure-default"]}
        if function:
            manifest["bootstrap"]["callable"] = function
    (out / "manifest.json").write_bytes(json.dumps(manifest, separators=(",", ":")).encode())


if __name__ == "__main__":
    stage(Path(sys.argv[1]), *sys.argv[2:])
