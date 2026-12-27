#!/usr/bin/env bash
# Ephemeral macOS ARM64 CI VM launcher using Tart (Apple Virtualization.framework).
#
# Security boundary:
#   - Runs ONE GitHub Actions / CNB job inside an APFS CoW-cloned disposable macOS VM,
#     then stops and deletes the VM so zero build state, keychain items, or credentials
#     survive between runs and the host MacStudio is never exposed.
#   - ONLY bind this runner to a PRIVATE orchestrator repository or PRIVATE CNB org;
#     NEVER register it directly on public repositories (`Eynzof/Hermes-CN-*`).
#
# Prerequisites on Apple Silicon host (MacStudio):
#   brew install cirruslabs/cli/tart
#   tart clone ghcr.io/cirruslabs/macos-sequoia-xcode:latest hermes-ci-base
#   (provision Xcode CLT, Rust, Node 22, pnpm 9.15, uv, Python 3.13, gh, actions-runner
#    inside hermes-ci-base, then shut it down cleanly before running this script)
#
# Usage:
#   RUNNER_REPO="Eynzof/hermes-cn-release-orchestrator" \
#   RUNNER_LABELS="self-hosted,macOS,ARM64,hermes-release-arm64" \
#   VM_SSH_PASS="<vm-admin-password>" \
#   scripts/ci/macos-arm64-ephemeral-vm.sh [base-image-name]

set -euo pipefail

BASE_IMAGE="${1:-hermes-ci-base}"
VM_CPU="${VM_CPU:-8}"
VM_MEMORY_MB="${VM_MEMORY_MB:-24576}"
VM_USER="${VM_USER:-admin}"
RUNNER_REPO="${RUNNER_REPO:?Set RUNNER_REPO to your PRIVATE orchestrator owner/repo}"
RUNNER_LABELS="${RUNNER_LABELS:-self-hosted,macOS,ARM64,hermes-release-arm64}"
RUNNER_DIR="${RUNNER_DIR:-/Users/${VM_USER}/actions-runner}"
VM_NAME="hermes-ephemeral-$(date +%Y%m%d-%H%M%S)-$$"

command -v tart >/dev/null 2>&1 || { echo "tart is required: brew install cirruslabs/cli/tart" >&2; exit 1; }
command -v gh >/dev/null 2>&1 || { echo "gh CLI is required to mint a short-lived registration token" >&2; exit 1; }

# Refuse to bind an ephemeral runner directly to a public GitHub repository.
is_private="$(gh repo view "$RUNNER_REPO" --json isPrivate --jq '.isPrivate')"
if [[ "$is_private" != "true" ]]; then
  echo "Refusing to attach a self-hosted macOS runner to public repository: $RUNNER_REPO" >&2
  exit 1
fi

cleanup() {
  echo "[ephemeral-vm] Tearing down and deleting $VM_NAME"
  tart stop "$VM_NAME" >/dev/null 2>&1 || true
  tart delete "$VM_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

echo "[ephemeral-vm] Cloning $BASE_IMAGE -> $VM_NAME (${VM_CPU} vCPU, ${VM_MEMORY_MB} MiB RAM)"
tart clone "$BASE_IMAGE" "$VM_NAME"
tart set "$VM_NAME" --cpu "$VM_CPU" --memory "$VM_MEMORY_MB"

echo "[ephemeral-vm] Booting headless VM $VM_NAME"
tart run "$VM_NAME" --no-graphics &
TART_PID=$!

VM_IP=""
for _ in $(seq 1 60); do
  if VM_IP="$(tart ip "$VM_NAME" 2>/dev/null)" && [[ -n "$VM_IP" ]]; then
    break
  fi
  sleep 2
done
if [[ -z "$VM_IP" ]]; then
  echo "[ephemeral-vm] Timed out waiting for VM IP address" >&2
  exit 1
fi
echo "[ephemeral-vm] VM ready at $VM_IP; minting one-shot GitHub registration token"

REG_TOKEN="$(gh api -X POST "repos/${RUNNER_REPO}/actions/runners/registration-token" --jq '.token')"
if [[ -z "$REG_TOKEN" ]]; then
  echo "[ephemeral-vm] Failed to obtain GitHub Actions registration token" >&2
  exit 1
fi

SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10)
if [[ -n "${VM_SSH_KEY:-}" ]]; then
  SSH_OPTS+=(-i "$VM_SSH_KEY")
fi

# Wait for SSH inside the freshly booted VM
for _ in $(seq 1 30); do
  if ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_IP}" "true" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "[ephemeral-vm] Starting one-shot ephemeral GitHub runner inside $VM_NAME"
# Pass the short-lived registration token over stdin (never in remote argv/ps).
printf '%s\n' "$REG_TOKEN" | ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_IP}" \
  "RUNNER_DIR=$(printf '%q' "$RUNNER_DIR") RUNNER_REPO=$(printf '%q' "$RUNNER_REPO") RUNNER_LABELS=$(printf '%q' "$RUNNER_LABELS") VM_NAME=$(printf '%q' "$VM_NAME") bash -s" <<'REMOTE'
set -euo pipefail
IFS= read -r REG_TOKEN
cd "$RUNNER_DIR"
./config.sh \
  --unattended \
  --ephemeral \
  --replace \
  --url "https://github.com/${RUNNER_REPO}" \
  --token "$REG_TOKEN" \
  --name "$VM_NAME" \
  --labels "$RUNNER_LABELS"
unset REG_TOKEN
./run.sh
REMOTE

echo "[ephemeral-vm] Job completed inside $VM_NAME; cleanup trap will destroy VM."
wait "$TART_PID" 2>/dev/null || true
