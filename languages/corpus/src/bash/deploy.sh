#!/usr/bin/env bash
# Deploy the current build to a target environment.
set -euo pipefail

readonly SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENVIRONMENT="${1:-staging}"
VERSION=${VERSION:-$(git rev-parse --short HEAD)}
declare -a HOSTS=(web1 web2 web3)

log() {
    local level=$1
    shift
    printf '%s [%s] %s\n' "$(date +%T)" "$level" "$*" >&2
}

die() {
    log ERROR "$@"
    exit 1
}

[[ -d "$SCRIPT_DIR/build" ]] || die "no build directory"

for host in "${HOSTS[@]}"; do
    log INFO "deploying $VERSION to $host ($ENVIRONMENT)"
    if ! rsync -az --delete "$SCRIPT_DIR/build/" "deploy@$host:/srv/app/"; then
        die "rsync to $host failed"
    fi
    ssh "deploy@$host" "systemctl restart app" || log WARN "restart failed on $host"
done

log INFO "done: ${#HOSTS[@]} hosts"
