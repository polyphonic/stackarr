#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
    printf 'Usage: stackarr fileflows status|url|open|enable|disable|apply\n'
    printf '       stackarr fileflows presets list\n'
    printf '       stackarr fileflows presets show <hevc|english-original-dubs>\n'
}

# Preset discovery/export is offline and independent of the installed runtime.
if [[ "${1:-}" == presets ]]; then
    case "${2:-}:$#" in
        list:2)
            printf '%s\t%s\n' hevc 'H.265 review copy' english-original-dubs 'Foreign dub review copy (verified English originals only)'
            exit 0
            ;;
        show:3)
            case "$3" in
                hevc|english-original-dubs) exec cat "$ROOT_DIR/presets/fileflows/$3.json" ;;
            esac
            ;;
    esac
    usage >&2
    exit 2
fi

# shellcheck source=lib/common.sh
source "$ROOT_DIR/lib/common.sh"

case "${1:-help}" in
    help|--help|-h) usage; exit 0 ;;
    apply) exec "$ROOT_DIR/scripts/service-apply.sh" apply fileflows ;;
    status|url|open|enable|disable) load_env ;;
    *) usage; exit 1 ;;
esac

local_url="http://127.0.0.1:${FILEFLOWS_WEB_PORT}"
case "$1" in
    status)
        if optional_service_enabled fileflows; then ok 'FileFlows is enabled'; else warn 'FileFlows is disabled'; fi
        printf 'URL: %s\nLibraries: /data/Movies and /data/TV Shows\n' "$local_url"
        stackarr_compose --profile fileflows ps fileflows
        ;;
    url) printf '%s\n' "$local_url" ;;
    open)
        url="$(browser_service_url fileflows || printf '%s\n' "$local_url")"
        if [[ "$(uname -s)" == Darwin ]]; then open "$url"; else printf '%s\n' "$url"; fi
        ;;
    enable|disable)
        enabled=false
        [[ "$1" == enable ]] && enabled=true
        set_env_value ENABLE_FILEFLOWS "$enabled"
        write_compose_env_file
        ok "FileFlows setting saved; run 'stackarr fileflows apply' to apply it."
        ;;
esac
