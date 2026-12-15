#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/common.sh
source "$ROOT_DIR/lib/common.sh"

usage() {
    cat <<'EOF'
Usage:
  stackarr service apply <compose-service> [compose-service...]
EOF
}

runtime_service_profile() {
    case "$1" in
        stackarr) printf 'stackarr\n' ;;
        radarr) printf 'movies\n' ;;
        sonarr) printf 'tv\n' ;;
        immich-ml) printf 'immich\n' ;;
        youtarr-db) printf 'youtarr\n' ;;
        *) printf '%s\n' "$1" ;;
    esac
}

runtime_service_enabled() {
    case "$1" in
        stackarr) stackarr_web_enabled ;;
        database) database_required ;;
        transmission|qbittorrent) torrent_client_enabled "$1" ;;
        plex) [[ "$(lowercase "${PLEX_INSTALL_MODE:-native}")" == "docker" ]] ;;
        jellyfin) [[ "$(lowercase "${JELLYFIN_INSTALL_MODE:-disabled}")" == "docker" ]] ;;
        radarr) optional_service_enabled movies ;;
        sonarr) optional_service_enabled tv ;;
        immich-ml) optional_service_enabled immich ;;
        youtarr-db) optional_service_enabled youtarr ;;
        redis)
            optional_service_enabled immich || optional_service_enabled romm || optional_service_enabled tracearr
            ;;
        *) optional_service_enabled "$1" ;;
    esac
}

validate_runtime_service() {
    case "$1" in
        stackarr|database|transmission|qbittorrent|prowlarr|sonarr|sonarr4k|radarr|radarr4k|bazarr|tinymediamanager|pulsarr|fileflows|tdarr|maintainerr|cleanuparr|mosquitto|homeassistant|frigate|agregarr|tracearr|redis|seerr|plex|jellyfin|recyclarr|flaresolverr|lidarr|tidarr|bookorbit|romm|questarr|youtarr|youtarr-db|immich|immich-ml)
            return 0
            ;;
        *)
            fail "Unsupported managed Compose service: $1"
            ;;
    esac
}

runtime_database_service_owned() {
    case "$1" in
        database) [[ "${POSTGRES_DEPLOYMENT_MODE:-managed}" == managed ]] ;;
        redis) [[ "${REDIS_DEPLOYMENT_MODE:-managed}" == managed ]] ;;
        youtarr-db) [[ "${YOUTARR_DATABASE_DEPLOYMENT_MODE:-managed}" == managed ]] ;;
        *) return 0 ;;
    esac
}

apply_service_runtime() {
    [[ "$#" -gt 0 ]] || {
        usage
        exit 1
    }

    print_header "Stackarr Service Runtime Apply"
    load_env
    # Reject the entire request before snapshots, reconciliation, or removals.
    local requested
    for requested in "$@"; do
        validate_runtime_service "$requested"
        runtime_database_service_owned "$requested" || fail "$requested is externally managed; runtime apply is unavailable"
    done
    write_compose_env_file
    ensure_docker_runtime
    # A single-app change must not restart the controller's own database.
    # Reconcile roles in place when it is already running; only start it when
    # absent/stopped or when database settings are the requested change.
    if database_required; then
        if [[ " $* " != *" database "* ]] && [[ "$(docker inspect database --format '{{.State.Running}}' 2>/dev/null || true)" == "true" ]]; then
            reconcile_running_shared_database
        else
            ensure_database_if_required
        fi
    fi

    local profile_args=()
    local service profile
    local youtarr_db_requested=false
    while IFS= read -r profile; do
        profile_args+=("$profile")
    done < <(compose_profile_args)

    for service in "$@"; do
        if [[ "$service" == "youtarr-db" ]]; then
            youtarr_db_requested=true
            break
        fi
    done

    if [[ "$youtarr_db_requested" == "true" ]]; then
        validate_runtime_service youtarr-db
        if runtime_service_enabled youtarr-db; then
            stackarr_compose "${profile_args[@]}" up -d --wait --force-recreate youtarr-db
            ok "youtarr-db container settings applied"
        else
            stackarr_compose --profile youtarr rm -f -s youtarr-db >/dev/null 2>&1 || true
            ok "youtarr-db is disabled; its stale container was removed"
        fi
    fi

    for service in "$@"; do
        [[ "$service" == "youtarr-db" ]] && continue
        validate_runtime_service "$service"
        profile="$(runtime_service_profile "$service")"

        if ! runtime_service_enabled "$service"; then
            prune_disabled_service_cloudflare_route "$service"
            stackarr_compose --profile "$profile" rm -f -s "$service" >/dev/null 2>&1 || true
            if [[ "$service" == "youtarr" ]] && runtime_database_service_owned youtarr-db; then
                stackarr_compose --profile youtarr rm -f -s youtarr-db >/dev/null 2>&1 || true
            fi
            ok "$service is disabled; its stale container was removed"
            continue
        fi

        case "$service" in
            fileflows) prepare_fileflows_mounts ;;
            tdarr)
                ensure_dir "$CONFIG_ROOT/tdarr"
                ensure_dir "$TDARR_CACHE_ROOT"
                ;;
            romm|immich|immich-ml|tracearr)
                if runtime_database_service_owned redis; then
                    stackarr_compose "${profile_args[@]}" up -d redis
                fi
                ;;
            questarr)
                if [[ "${QUESTARR_ROMM_IMPORT_ENABLED:-false}" == "true" ]]; then
                    stackarr_compose "${profile_args[@]}" up -d --wait clamav
                else
                    stackarr_compose --profile questarr-import rm -f -s clamav >/dev/null 2>&1 || true
                fi
                ;;
            youtarr)
                ensure_dir "$YOUTARR_OUTPUT_ROOT"
                ensure_dir "$YOUTARR_CONFIG_ROOT"
                ensure_dir "$YOUTARR_JOBS_ROOT"
                ensure_dir "$YOUTARR_IMAGES_ROOT"
                if runtime_database_service_owned youtarr-db; then
                    stackarr_compose "${profile_args[@]}" up -d --wait youtarr-db
                fi
                ;;
            homeassistant|frigate)
                ensure_dir "$MOSQUITTO_CONFIG_ROOT"
                ensure_dir "$HOMEASSISTANT_CONFIG_ROOT"
                ensure_dir "$FRIGATE_CONFIG_ROOT"
                ensure_dir "$FRIGATE_MEDIA_ROOT"
                stackarr_compose "${profile_args[@]}" up -d --wait mosquitto
                ;;
        esac

        if [[ "$service" == "database" ]]; then
            ok "database runtime settings reconciled"
            continue
        fi

        stackarr_compose "${profile_args[@]}" up -d --wait --wait-timeout 180 --force-recreate --no-deps "$service"
        if [[ "$service" == tdarr ]]; then "$ROOT_DIR/scripts/tdarr.sh" configure; fi
        if [[ "$service" == homeassistant ]]; then
            HOMEASSISTANT_URL="$(service_url homeassistant "$HOMEASSISTANT_URL" "${HOMEASSISTANT_PORT:-8123}")" \
                STACKARR_DATABASE_FILE="$(default_stackarr_database_file)" \
                node "$ROOT_DIR/scripts/homeassistant-configure.cjs" || warn "Home Assistant health token is not configured; finish HA onboarding/MFA or enter a token in service settings, then re-apply homeassistant"
        fi
        ok "$service container settings applied"
    done
}

case "${1:-help}" in
    apply)
        shift
        apply_service_runtime "$@"
        ;;
    help|--help|-h)
        usage
        ;;
    *)
        usage
        exit 1
        ;;
esac
