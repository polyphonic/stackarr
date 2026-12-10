#!/bin/bash
# Login-only, read-only inventory. Never reconcile a changed project at login.
set -euo pipefail
project="${COMPOSE_PROJECT_NAME:-stackarr}"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid Compose project; login cancelled' >&2; exit 1; }
ids="$(docker ps -aq --filter "label=com.docker.compose.project=$project")"
[[ -n "$ids" ]] || { echo 'No existing managed containers; login will not create a project. Run stackarr up explicitly.' >&2; exit 1; }
# ps is an inventory, not a start command. Existing stopped containers may
# encode a manual stop or storage-monitor intervention; do not guess.
running="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter status=running)"
[[ -n "$running" ]] || { echo 'No managed containers running; login will not override manual-stop or storage-guard intent. Inspect storage, then run stackarr up explicitly.' >&2; exit 1; }
# A completed one-shot initializer or a deliberately disabled optional service
# is not grounds to disrupt already-running workloads.
echo 'Existing managed containers preserved; login did not apply Compose or change container state. Inspect any missing services separately.'
