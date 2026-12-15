# Sourced after loading authoritative runtime config.
privacy_check_managed_warp() {
    local owner actual name id
    local filters=(--filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
        --filter 'label=com.docker.compose.oneoff=False')
    if ! owner=$(docker ps -aq --no-trunc "${filters[@]}" --filter 'label=io.stackarr.privacy.provider=warp' 2>/dev/null) || [[ -z "$owner" ]]; then
        [[ ! -f "$STATE_ROOT/privacy/managed" ]] || fail 'Cannot find the installed managed WARP owner'
        return 1  # No detected installation; retain the saved-account check.
    fi
    [[ $owner =~ ^[0-9a-f]{64}$ ]] || fail 'Expected exactly one managed WARP owner'
    actual=$(docker inspect --type container --format '{{.Id}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "io.stackarr.privacy.provider"}} {{index .Config.Labels "io.stackarr.privacy.gateway"}} {{.State.Running}} {{with .State.Health}}{{.Status}}{{end}}' "$owner" 2>/dev/null) ||
        fail 'Cannot inspect the managed WARP owner'
    [[ "$actual" == "$owner $COMPOSE_PROJECT_NAME warp warp warp true healthy" ]] || fail 'Managed WARP gateway is not healthy or has the wrong identity'
    for name in "$PREFERRED_TORRENT_CLIENT" prowlarr flaresolverr; do
        if [[ "$name" == flaresolverr && "$ENABLE_FLARESOLVERR" != true ]]; then continue; fi
        id=$(docker ps -aq --no-trunc "${filters[@]}" --filter "label=com.docker.compose.service=$name" 2>/dev/null) || fail "Cannot find $name"
        [[ $id =~ ^[0-9a-f]{64}$ ]] || fail "Expected exactly one $name container"
        actual=$(docker inspect --type container --format '{{.Id}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.State.Running}} {{.HostConfig.NetworkMode}}' "$id" 2>/dev/null) || fail "Cannot inspect $name"
        [[ "$actual" == "$id $COMPOSE_PROJECT_NAME $name true container:$owner" ]] || fail "Not attached: $name"
    done
    ok 'Managed WARP: one healthy gateway, selected apps attached. Public egress was not tested.'
}

# Never persist a resolved model: it contains passwords, and an old snapshot
# could override a later stack-wide credential rotation.
privacy_compose() (
    set -eo pipefail
    local project_dir="$1" compose_file="$2" action="$3" item profile model
    shift 3
    local opts=(--project-name "${COMPOSE_PROJECT_NAME:-stackarr}" --project-directory "$project_dir")
    local sources=(-f "$compose_file") profiles=() command_args=()
    if [[ -n "${STACKARR_STORAGE_POLICY:-}" ]]; then
        sources+=(-f "$project_dir/storage-override.json")
    fi
    while IFS= read -r profile; do
        profiles+=("$profile")
    done < <(compose_profile_args)
    case "$PRIVACY_PROVIDER" in
        warp) profiles+=(--profile warp-manual) ;;
        gluetun) ;;
        *) fail 'Unknown privacy provider. Refusing direct startup.' ;;
    esac
    export PRIVACY_PROVIDER STATE_ROOT COMPOSE_PROJECT_NAME PREFERRED_TORRENT_CLIENT ENABLE_FLARESOLVERR
    # Do not let the selected service's --no-deps optimization bypass a
    # gateway health dependency during updates or partial service repairs.
    while [[ "${1:-}" == --profile ]]; do shift 2; done
    local controller_only=false inventory service owner
    local wrapper=()
    if [[ "$action" == up && "${!#}" == stackarr ]]; then
        controller_only=true
        for item in "${@:2:$#-2}"; do
            case "$item" in
                -d|--detach|--force-recreate|--no-deps|--wait|--pull|never|always|missing) ;;
                *) controller_only=false ;;
            esac
        done
        if [[ "$controller_only" == true ]]; then
            wrapper=(node "$ROOT_DIR/scripts/controller-upgrade.cjs" "$COMPOSE_PROJECT_NAME")
        fi
    fi
    for item in "$@"; do
        [[ "$controller_only" == true || "$item" != --no-deps ]] || continue
        command_args+=("$item")
    done
    if ! model="$(docker compose "${opts[@]}" "${sources[@]}" "${profiles[@]}" config --format json |
        python3 -IB "$ROOT_DIR/scripts/privacy_routing.py")" || [[ -z "$model" ]]; then
        fail 'Privacy routing could not be prepared. Refusing to use a direct connection.'
    fi
    if [[ "$controller_only" == false && ( "$action" == up || "$action" == create || "$action" == run ) ]]; then
        # Validate the final input before making any account changes.
        printf '%s' "$model" | docker compose "${opts[@]}" -f - "${profiles[@]}" config --quiet ||
            fail 'Invalid privacy configuration. Startup cancelled.'
        inventory=$(docker ps -a --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
            --format '{{.Label "com.docker.compose.service"}} {{.Label "io.stackarr.privacy.gateway"}}') ||
            fail 'Cannot verify the existing VPN owner.'
        while read -r service owner; do
            case "$service" in
                vpn|vpn-node|warp-network|privacy-private|privacy-bridge)
                    fail 'Migrate the previous VPN layout before starting the managed gateway.' ;;
                warp|gluetun)
                    [[ "$owner" == "$service" ]] || fail 'An unmanaged gateway already owns this service.' ;;
            esac
        done <<<"$inventory"
        case "$PRIVACY_PROVIDER" in
            warp)
                export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
                python3 -IB "$ROOT_DIR/scripts/privacy_cloudflare.py" ensure || fail 'Cloudflare enrollment failed. Startup cancelled.'
                ;;
            gluetun)
                export GLUETUN_WIREGUARD_CONFIG
                python3 -IB "$ROOT_DIR/scripts/privacy_wireguard.py" install || fail 'Invalid WireGuard configuration. Startup cancelled.'
                # A replaced bind file otherwise leaves a running gateway on the old inode.
                model="$(printf '%s' "$model" | python3 -IB -c '
import json, os, sys
data = json.load(sys.stdin)
profile = os.stat(os.path.join(os.environ["STATE_ROOT"], "privacy", "gluetun", "wg0.conf"))
for service in data["services"].values():
    if service.get("network_mode") == "service:gluetun" or service.get("labels", {}).get("io.stackarr.privacy.gateway"):
        service.setdefault("labels", {})["io.stackarr.privacy.revision"] = f"{profile.st_ino}-{profile.st_mtime_ns}"
print(json.dumps(data))')" || fail 'Cannot verify the saved WireGuard profile.'
                ;;
        esac
        if [[ "$action" == up || "$action" == create ]]; then
            migrate_legacy_image_volumes || fail 'Cannot prepare existing service data.'
        fi
    fi
    unset GLUETUN_WIREGUARD_CONFIG CLOUDFLARE_API_TOKEN
    printf '%s' "$model" | ${wrapper[@]+"${wrapper[@]}"} docker compose "${opts[@]}" -f - "${profiles[@]}" "${command_args[@]}"
)
