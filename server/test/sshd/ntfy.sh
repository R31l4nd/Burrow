#!/usr/bin/env bash
# server/test/sshd/ntfy.sh up|down - a throwaway ntfy server on this
# machine's localhost:${NTFY_PORT:-5002}, for the push tests.
set -euo pipefail
# shellcheck source=scripts/docker-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/docker-lib.sh"
PORT="${NTFY_PORT:-5002}"
NAME="${NTFY_CONTAINER:-burrowtest-ntfy}"
NTFY="binwiederhier/ntfy:latest@sha256:0d9454429e6ae94723076da75068319e9ad6a9a0d1a4cf73004ba9f21a48e16d"
case "${1:-}" in
  up)
    docker rm -fv "$NAME" >/dev/null 2>&1 || true
    docker run -d --label burrow.ignore=true "${HELPER_LIMITS[@]}" --name "$NAME" -p "127.0.0.1:${PORT}:80" "$NTFY" serve >/dev/null
    for _ in $(seq 1 50); do
      curl -fs "http://127.0.0.1:${PORT}/v1/health" >/dev/null 2>&1 && break
      sleep 0.2
    done
    ;;
  down)
    docker rm -fv "$NAME" >/dev/null 2>&1 || true
    ;;
  *) echo "usage: $0 up|down"; exit 2 ;;
esac
