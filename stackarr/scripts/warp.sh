#!/bin/bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../lib/common.sh
source "$ROOT_DIR/lib/common.sh"

case "${1:-}" in
    start)
        [[ $# == 1 ]] || fail 'Usage: stackarr warp start'
        load_env
        ensure_docker_runtime
        export WARP_MDM_FILE="${WARP_MDM_FILE:-}" WARP_STATE_VOLUME="${WARP_STATE_VOLUME:-stackarr-warp-official-state}"
        export WARP_IMAGE="${WARP_IMAGE:-cloudflare/mesh:2026.10.0}"
        python3 -IB "$ROOT_DIR/scripts/warp-preflight.py" || fail 'WARP retained-device preflight refused startup'
        # Never pull or build a substitute; the inspected vendor image must be
        # locally present. No other Compose services are recreated.
        stackarr_compose --profile warp-manual up -d --pull never warp
        ok 'Official WARP owner started; verify registration, status and tunnel manually before any use'
        ;;
    *) fail 'Usage: stackarr warp start (retained device only; no enrollment or workload attachment)' ;;
esac
