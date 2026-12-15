#!/bin/sh
set -eu

log() {
    printf 'transmission-delete-unsafe: %s\n' "$*" >&2
}

is_unsafe_name() {
    case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
        *.exe|*.exe.part|*.scr|*.scr.part|*.bat|*.bat.part|*.cmd|*.cmd.part|*.msi|*.msi.part|*.js|*.js.part|*.jse|*.jse.part|*.vbs|*.vbs.part|*.vbe|*.vbe.part|*.wsf|*.wsf.part|*.ps1|*.ps1.part|*.com|*.com.part|*.pif|*.pif.part|*.lnk|*.lnk.part|*.apk|*.apk.part|*.dmg|*.dmg.part|*.pkg|*.pkg.part)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

is_unsafe_torrent_name() {
    case "$1" in
        *\\*)
            return 0
            ;;
        *)
            return 1
            ;;
    esac
}

remove_torrent_if_possible() {
    [ -n "${torrent_id:-}" ] || return 0
    case "$torrent_id" in
        0*) return 0 ;;
        *[!0-9]*) return 0 ;;
    esac
    command -v curl >/dev/null 2>&1 || return 0
    [ -n "${USER:-}" ] || return 0
    [ -n "${PASS:-}" ] || return 0

    # Keep credentials out of process arguments. Address this local daemon only.
    rpc_url="${STACKARR_TRANSMISSION_RPC_URL:-http://127.0.0.1:9091/transmission/rpc}"
    case "$rpc_url" in http://127.0.0.1:*/*) ;; *) return 0 ;; esac
    authority=${rpc_url#http://127.0.0.1:}
    case "${authority%%/*}" in ''|*[!0-9]*) return 0 ;; esac
    auth_header() { printf 'Authorization: Basic '; printf '%s:%s' "$USER" "$PASS" | base64 | tr -d '\n'; printf '\n'; }
    session_id="$(auth_header | curl -q --globoff --noproxy '*' -sS --max-time 5 -D - -o /dev/null -H @- "$rpc_url" 2>/dev/null \
        | tr -d '\r' \
        | awk 'tolower($1) == "x-transmission-session-id:" {print $2; exit}')" || return 0
    [ -n "$session_id" ] || return 0

    { auth_header; printf 'X-Transmission-Session-Id: %s\n' "$session_id"; } | curl -q --globoff --noproxy '*' -fsS --max-time 5 -H @- \
        -H 'Content-Type: application/json' \
        --data-binary "{\"method\":\"torrent-remove\",\"arguments\":{\"ids\":[$torrent_id],\"delete-local-data\":false}}" \
        "$rpc_url" >/dev/null 2>&1 || true
}

delete_if_unsafe() {
    path="$1"
    [ -f "$path" ] && [ ! -L "$path" ] || return 0

    if is_unsafe_name "$path"; then
        if ! rm -f "$path"; then
            log 'could not delete unsafe payload'
            return 1
        fi
        log "deleted unsafe payload: $path"
        printf 'unsafe\n'
    fi
}

if [ "${1:-}" = --scan-names ]; then
    shift
    for path do delete_if_unsafe "$path"; done
    exit 0
fi

target_dir="${TR_TORRENT_DIR:-}"
target_name="${TR_TORRENT_NAME:-}"
torrent_id="${TR_TORRENT_ID:-}"
unsafe_found=false

[ -n "$target_dir" ] || exit 0
[ -n "$target_name" ] || exit 0

if is_unsafe_torrent_name "$target_name"; then
    log "removed unsafe torrent name: $target_name"
    remove_torrent_if_possible
    exit 1
fi

case "$target_name" in .|..|*/*) log 'invalid torrent leaf'; exit 1 ;; esac
target_path="$target_dir/$target_name"
[ ! -L "$target_path" ] || exit 1

inspect_completed_payload() {
    # Never run the payload. Read just the DOS and PE headers, not the media body.
    python3 -IB - "$target_dir" "$target_name" "$completed" <<'PY'
import os, secrets, stat, sys

parent, name, complete = sys.argv[1:]
base = os.path.dirname(complete)
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
contained = 0

def inspect(directory, leaf):
    global contained
    if leaf.lower().endswith('.part'):
        return
    st = os.stat(leaf, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISREG(st.st_mode) or st.st_size < 90:
        return
    fd = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    try:
        current = os.fstat(fd)
        if not os.path.samestat(st, current) or not stat.S_ISREG(current.st_mode):
            raise OSError('payload identity changed')
        head = os.pread(fd, 64, 0)
        if len(head) != 64 or head[:2] != b'MZ':
            return
        offset = int.from_bytes(head[60:64], 'little')
        if not 64 <= offset <= st.st_size - 26:
            return
        pe = os.pread(fd, 26, offset)
        if pe[:4] != b'PE\0\0' or pe[24:26] not in (b'\x0b\x01', b'\x0b\x02'):
            return
        if current.st_nlink != 1:
            raise OSError('linked payload')
        vault = '.stackarr-quarantine'
        try:
            os.mkdir(vault, 0o700, dir_fd=root)
        except FileExistsError:
            pass
        q = os.open(vault, flags, dir_fd=root)
        try:
            info = os.fstat(q)
            if info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_dev != st.st_dev:
                raise OSError('quarantine is not private or on the same device')
            if not os.path.samestat(st, os.stat(leaf, dir_fd=directory, follow_symlinks=False)):
                raise OSError('payload identity changed')
            dest = secrets.token_hex(16) + '.blocked'
            os.rename(leaf, dest, src_dir_fd=directory, dst_dir_fd=q)
            contained += 1
            if not os.path.samestat(st, os.stat(dest, dir_fd=q, follow_symlinks=False)):
                raise OSError('quarantine identity changed')
            os.fchmod(fd, 0)
        finally:
            os.close(q)
    finally:
        os.close(fd)

def fail(_):
    raise OSError('cannot traverse payload')

try:
    if base in ('', '/') or os.path.realpath(base) != base or os.path.normpath(complete) != complete:
        sys.exit(2)
    root = os.open(base, flags)
    directory = os.open(os.path.basename(complete), flags, dir_fd=root)
    if parent != complete:
        directory = os.open(os.path.basename(parent), flags, dir_fd=directory)
    if stat.S_ISDIR(os.stat(name, dir_fd=directory, follow_symlinks=False).st_mode):
        for _, _, files, child in os.fwalk(name, dir_fd=directory, follow_symlinks=False, onerror=fail):
            for leaf in files:
                inspect(child, leaf)
    else:
        inspect(directory, name)
except (OSError, RecursionError):
    sys.exit(43 if contained else 2)
sys.exit(42 if contained else 0)
PY
}

# The generated added callback explicitly bypasses content scanning. Settings
# and category values come from the Transmission service, not host paths.
completed="${TRANSMISSION_DOWNLOAD_DIR:-/downloads/complete}"
completed="${completed%/}"
scoped=false
for category in "${RADARR_CATEGORY-radarr}" "${SONARR_CATEGORY-tv-sonarr}" \
                "${RADARR_4K_CATEGORY:-}" "${SONARR_4K_CATEGORY:-}"; do
    case "$category" in ''|.|..|*/*|*,*) continue ;; esac
    if [ "$target_dir" = "$completed/$category" ]; then
        scoped=true
    elif [ "$target_dir" = "$completed" ]; then
        case ",${TR_TORRENT_LABELS:-}," in *",$category,"*) scoped=true ;; esac
    fi
done
if [ "${TR_TORRENT_EVENT:-done}" = done ] && [ "$scoped" = true ] && [ -e "$target_path" ]; then
    rc=0
    inspect_completed_payload || rc=$?
    case "$rc" in
        0) ;;
        42|43) log 'Windows executable quarantined outside import tree'; unsafe_found=true ;;
    esac
    case "$rc" in
        0|42) ;;
        *) log 'payload inspection incomplete; applying filename policy' ;;
    esac
fi

if [ -f "$target_path" ]; then
    if [ -n "$(delete_if_unsafe "$target_path")" ]; then unsafe_found=true; fi
elif [ -d "$target_path" ]; then
    if [ -n "$(find "$target_path" -type f -exec sh "$0" --scan-names {} +)" ]; then
        unsafe_found=true
        find "$target_path" -depth -type d -empty -delete 2>/dev/null || true
    fi
fi

if [ "$unsafe_found" = true ]; then
    remove_torrent_if_possible
    exit 1
fi
