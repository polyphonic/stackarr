#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# Container-local marker shared by the server, MCP, CLI, and docker-exec readers.
# Never derive restart time from a reader's own process uptime.
export STACKARR_CONTROLLER_STARTED_AT="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
printf '%s\n' "$STACKARR_CONTROLLER_STARTED_AT" > /tmp/stackarr-controller-started-at
SCHEDULER_PID=""
SERVER_PID=""
MCP_HTTP_PID=""
RECOVERY_PID=""
ARCHIVE_PID=""
LINKS_PID=""

shutdown() {
    trap - INT TERM
    if [[ -n "$LINKS_PID" ]]; then
        kill "$LINKS_PID" 2>/dev/null || true
        wait "$LINKS_PID" 2>/dev/null || true
    fi
    if [[ -n "$RECOVERY_PID" ]]; then
        kill "$RECOVERY_PID" 2>/dev/null || true
    fi
    if [[ -n "$ARCHIVE_PID" ]]; then
        kill "$ARCHIVE_PID" 2>/dev/null || true
    fi
    if [[ -n "$SCHEDULER_PID" ]]; then
        kill "$SCHEDULER_PID" 2>/dev/null || true
    fi
    if [[ -n "$SERVER_PID" ]]; then
        kill "$SERVER_PID" 2>/dev/null || true
    fi
    if [[ -n "$MCP_HTTP_PID" ]]; then
        kill "$MCP_HTTP_PID" 2>/dev/null || true
    fi
    wait "$SCHEDULER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    wait "$MCP_HTTP_PID" 2>/dev/null || true
    wait "$RECOVERY_PID" 2>/dev/null || true
    wait "$ARCHIVE_PID" 2>/dev/null || true
}

trap shutdown INT TERM

if [[ -n "${STACKARR_PRIVATE_LINKS:-}" ]]; then
    env -i PATH="$PATH" STACKARR_PRIVATE_LINKS="$STACKARR_PRIVATE_LINKS" \
        bash "$ROOT_DIR/scripts/retry-worker.sh" private-links python3 -IB "$ROOT_DIR/scripts/privacy_peer.py" &
    LINKS_PID="$!"
fi

"$ROOT_DIR/scripts/startup-recovery.sh" &
RECOVERY_PID="$!"

case "${STACKARR_ARCHIVE_WORKER_ENABLED:-true}" in
    0|false|False|FALSE|no|No|NO|off|Off|OFF) ;;
    *) bash "$ROOT_DIR/scripts/torrent-archive-worker.sh" & ARCHIVE_PID="$!" ;;
esac

case "${STACKARR_SCHEDULER_ENABLED:-true}" in
    0|false|False|FALSE|no|No|NO|off|Off|OFF)
        ;;
    *)
        bash "$ROOT_DIR/scripts/retry-worker.sh" scheduler "$ROOT_DIR/scripts/scheduler.sh" &
        SCHEDULER_PID="$!"
        ;;
esac

node apps/frontend/server.js &
SERVER_PID="$!"

STACKARR_MCP_HTTP_LISTEN_HOST=127.0.0.1 bash "$ROOT_DIR/scripts/retry-worker.sh" mcp node packages/mcp/dist/index.js serve-http &
MCP_HTTP_PID="$!"

# Only the web server is essential to the controller lifecycle. A scheduler
# failure caused by a transient authoritative read must not take down web/MCP.
STATUS=0
wait "$SERVER_PID" || STATUS="$?"
shutdown
exit "$STATUS"
