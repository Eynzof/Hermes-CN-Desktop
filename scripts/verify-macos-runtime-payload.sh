#!/usr/bin/env bash
set -euo pipefail

payload="${1:-static/bundled-runtime/hermes-agent-cn-runtime-darwin-arm64.zip}"
tmp_dir=""
runtime_root_name="${2:-}"

cleanup() {
  if [[ -n "$tmp_dir" ]]; then
    rm -rf "$tmp_dir"
  fi
}
trap cleanup EXIT

if [[ -f "$payload" ]]; then
  tmp_dir="$(mktemp -d)"
  unzip -q "$payload" -d "$tmp_dir"
  if [[ -z "$runtime_root_name" ]]; then
    runtime_root_name="$(basename "$payload" .zip)"
  fi
  runtime_dir="$tmp_dir/$runtime_root_name"
  if [[ ! -d "$runtime_dir" ]]; then
    runtime_dirs=()
    while IFS= read -r dir; do
      runtime_dirs+=("$dir")
    done < <(find "$tmp_dir" -mindepth 1 -maxdepth 1 -type d -name 'hermes-agent-cn-runtime-darwin-*' -print)
    if [[ "${#runtime_dirs[@]}" -eq 1 ]]; then
      runtime_dir="${runtime_dirs[0]}"
    fi
  fi
elif [[ -d "$payload" ]]; then
  runtime_dir="${payload%/}"
else
  echo "Bundled macOS runtime payload not found: $payload" >&2
  exit 1
fi

if [[ ! -d "$runtime_dir" ]]; then
  echo "Bundled macOS runtime root not found after extraction: $runtime_dir" >&2
  exit 1
fi

if find "$runtime_dir" -type d -name '*__hermes_framework_payload' -print -quit | grep -q .; then
  echo "Relocated macOS framework payloads are no longer allowed in bundled runtime resources." >&2
  exit 1
fi

verify_signature() {
  local path="$1"
  codesign --verify --strict "$path"
}

detect_jobs() {
  local ncpu=4
  if command -v sysctl >/dev/null 2>&1; then
    ncpu="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
  fi
  if [[ "$ncpu" -gt 8 ]]; then
    ncpu=8
  elif [[ "$ncpu" -lt 1 ]]; then
    ncpu=1
  fi
  printf '%s\n' "$ncpu"
}

echo "Verifying bundled macOS runtime payload signatures."
echo "Runtime payload: $payload"

launcher_count=0
for launcher in "$runtime_dir"/hermes-agent-cn-runtime-darwin-{arm64,x64}; do
  [[ -f "$launcher" ]] || continue
  verify_signature "$launcher"
  if ! entitlement="$(codesign --display --entitlements - --xml "$launcher" |
    /usr/bin/plutil -extract 'com\.apple\.security\.cs\.allow-unsigned-executable-memory' raw -expect bool -)" ||
    [[ "$entitlement" != true ]]; then
    echo "Missing required allow-unsigned-executable-memory entitlement: $launcher" >&2
    exit 1
  fi
  launcher_count=$((launcher_count + 1))
done
if [[ "$launcher_count" -ne 1 ]]; then
  echo "Expected one signed macOS runtime launcher in $runtime_dir, found $launcher_count." >&2
  exit 1
fi

framework_count=0
interpreter_count=0
while IFS= read -r -d '' framework; do
  verify_signature "$framework"
  framework_count=$((framework_count + 1))
  if [[ "$framework" == "$runtime_dir/_internal/Python.framework" ]]; then
    interpreter_count=$((interpreter_count + 1))
  fi
done < <(find "$runtime_dir" -type d -name '*.framework' -print0)

# Single-pass Mach-O inventory by 4-byte magic (avoids forking `file` on
# thousands of .py/.json/.js files; disambiguates 0xCAFEBABE Java class files
# via nfat_arch <= 32 and confirms ambiguous hits via `file`).
macho_list="$(mktemp)"
trap 'rm -f "$macho_list"; cleanup' EXIT

python3 - "$runtime_dir" "$macho_list" <<'PY'
import os
import struct
import subprocess
import sys

root, out_path = sys.argv[1], sys.argv[2]
MACHO_THIN = {
    b"\xfe\xed\xfa\xce",  # MH_MAGIC
    b"\xce\xfa\xed\xfe",  # MH_CIGAM
    b"\xfe\xed\xfa\xcf",  # MH_MAGIC_64
    b"\xcf\xfa\xed\xfe",  # MH_CIGAM_64
}
MACHO_FAT = {
    b"\xca\xfe\xba\xbe",  # FAT_MAGIC (also Java .class magic)
    b"\xbe\xba\xfe\xca",  # FAT_CIGAM
    b"\xca\xfe\xba\xbf",  # FAT_MAGIC_64
    b"\xbf\xba\xfe\xca",  # FAT_CIGAM_64
}

confirmed = []
ambiguous_fat = []

for dirpath, _dirnames, filenames in os.walk(root):
    for name in filenames:
        full = os.path.join(dirpath, name)
        if os.path.islink(full):
            continue
        try:
            with open(full, "rb") as fh:
                head = fh.read(8)
        except OSError:
            continue
        if len(head) < 4:
            continue
        magic = head[:4]
        if magic in MACHO_THIN:
            confirmed.append(full)
        elif magic in MACHO_FAT and len(head) >= 8:
            # Java class files have version >= 45 in bytes 6..8; Mach-O fat
            # binaries carry a small big-endian architecture count in bytes 4..8.
            nfat = struct.unpack(">I", head[4:8])[0]
            if 1 <= nfat <= 32:
                ambiguous_fat.append(full)

if ambiguous_fat:
    proc = subprocess.run(
        ["file", "-b", "--", *ambiguous_fat],
        capture_output=True,
        text=True,
        check=True,
    )
    for path_item, desc in zip(ambiguous_fat, proc.stdout.splitlines()):
        if "Mach-O" in desc:
            confirmed.append(path_item)

confirmed.sort()
with open(out_path, "wb") as out:
    for item in confirmed:
        out.write(item.encode("utf-8") + b"\0")
PY

macho_count=0
while IFS= read -r -d '' path; do
  macho_count=$((macho_count + 1))
  if [[ "${path%/*}" == "$runtime_dir/_internal" && "${path##*/}" == libpython3.*.dylib ]]; then
    interpreter_count=$((interpreter_count + 1))
  fi
done < "$macho_list"

if [[ "$macho_count" -eq 0 ]]; then
  echo "No Mach-O file found in bundled macOS runtime payload." >&2
  exit 1
fi

if [[ "$interpreter_count" -eq 0 ]]; then
  echo "Missing signed Python.framework or standalone libpython in bundled macOS runtime." >&2
  exit 1
fi

verify_jobs="$(detect_jobs)"
xargs -0 -P "$verify_jobs" -n 1 codesign --verify --strict < "$macho_list"

echo "Verified $framework_count framework bundle(s) and $macho_count Mach-O file(s) (jobs=$verify_jobs)."
