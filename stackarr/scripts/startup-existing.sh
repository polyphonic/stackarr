#!/bin/bash
# Login only. No rendering, pulling or reconciling a changed project.
set -euo pipefail
project="${COMPOSE_PROJECT_NAME:-stackarr}"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid Compose project; login cancelled' >&2; exit 1; }
if [[ "${STACKARR_RUN_SOURCE:-}" == startup && -n "${STACKARR_STORAGE_POLICY:-}" ]]; then
    scripts="$(cd "$(dirname "$0")" && pwd)"
    [[ -d "${STATE_ROOT:-}" && "$STACKARR_STORAGE_POLICY" == "$STATE_ROOT/storage-policy.json" ]] || exit 1
    exec python3 -IB "$scripts/maintenance-lock.py" "$STATE_ROOT" --wait 60 -- \
        python3 -IB "$scripts/boot_recovery.py" "$project"
fi
ids="$(docker ps -aq --filter "label=com.docker.compose.project=$project")"
[[ -n "$ids" ]] || { echo 'No existing managed containers; login will not create a project. Run stackarr up explicitly.' >&2; exit 1; }
# ps is an inventory, not a start command. Existing stopped containers may
# encode a manual stop or storage-monitor intervention; do not guess.
running="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter status=running)"
[[ -n "$running" ]] || { echo 'No managed containers running; login will not override manual-stop or storage-guard intent. Inspect storage, then run stackarr up explicitly.' >&2; exit 1; }
# A completed one-shot initializer or a deliberately disabled optional service
# is not grounds to disrupt already-running workloads.
echo 'Existing managed containers preserved; login did not apply Compose or change container state. Inspect any missing services separately.'
