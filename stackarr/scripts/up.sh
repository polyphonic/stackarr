#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/common.sh
source "$ROOT_DIR/lib/common.sh"

print_header "Stackarr Up"
unset STACKARR_BOOT_DATABASE_READY
if [[ "${STACKARR_RUN_SOURCE:-}" == startup ]]; then
    wait_for_docker_runtime "${STACKARR_DOCKER_WAIT_SECONDS:-600}"
fi
load_env
wait_for_stackarr_storage
if [[ "${STACKARR_RUN_SOURCE:-}" == "startup" ]]; then
    # Login only recovers existing IDs. Never apply a new Compose model here.
    export STACKARR_COMPOSE_PROJECT_DIR="$(stackarr_compose_project_dir)"
    "$ROOT_DIR/scripts/startup-existing.sh"
    exit 0
else
    ensure_docker_runtime
fi

if installed_managed_database; then
    STACKARR_DATABASE_MODE=postgres
fi
if start_existing_database_for_runtime_config && load_postgres_runtime_config_through_database; then
    # Persist only non-secret topology after loading credentials into this process.
    write_compose_env_file
fi

# An installed PostgreSQL stack must never reconcile from bootstrap flags if
# the authoritative settings cannot be read during a controller restart.
if installed_managed_database; then
    load_postgres_runtime_config || fail "Unable to load authoritative PostgreSQL runtime settings; startup cancelled"
    write_compose_env_file
fi
write_compose_env_file
if optional_service_enabled tdarr; then
    ensure_dir "$CONFIG_ROOT/tdarr"
    ensure_dir "$TDARR_CACHE_ROOT"
fi
if optional_service_enabled youtarr; then
    ensure_dir "$YOUTARR_OUTPUT_ROOT"
    ensure_dir "$YOUTARR_CONFIG_ROOT"
    ensure_dir "$YOUTARR_JOBS_ROOT"
    ensure_dir "$YOUTARR_IMAGES_ROOT"
fi
ensure_database_if_required

# The controller may have been unavailable while load_env ran. Once the
# database is healthy, refresh authoritative settings directly through its
# loopback port before selecting profiles or recreating containers.
if [[ "$(lowercase "${STACKARR_DATABASE_MODE:-}")" == "postgres" ]] && load_postgres_runtime_config; then
    write_compose_env_file
fi

if optional_service_enabled fileflows; then prepare_fileflows_mounts; fi
profile_args=()
while IFS= read -r profile_arg; do
    profile_args+=("$profile_arg")
done < <(compose_profile_args)
"$ROOT_DIR/scripts/naming.sh" prestart || true
stackarr_compose "${profile_args[@]}" up -d --remove-orphans
recover_database_startup_failures
remove_database_init_sidecar
refresh_stackarr_web_storage_mounts "${profile_args[@]}"
remove_inactive_torrent_client_container
remove_disabled_optional_containers
"$ROOT_DIR/scripts/naming.sh" apply --wait --skip-tmm || true
"$ROOT_DIR/scripts/downloads.sh" apply --wait || true
if flag_enabled "${STACKARR_CONFIGURE_SEERR:-false}"; then
    "$ROOT_DIR/scripts/requests.sh" apply --wait || true
else
    warn "Seerr request presets were not applied because STACKARR_CONFIGURE_SEERR is false"
fi
"$ROOT_DIR/scripts/bookorbit.sh" credentials apply --wait || true
if optional_service_enabled tdarr; then "$ROOT_DIR/scripts/tdarr.sh" configure; fi
ok "Stackarr services are starting"
warn "Run 'bin/stackarr configure' after first boot or after image resets"
ok "Repo-managed naming and download presets were re-applied"
