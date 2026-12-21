#!/usr/bin/env bash
# server/test/sshd/mailpit.sh up|down - a throwaway mail server for the
# e-mail tests: SMTP on localhost:${MAILPIT_SMTP_PORT:-1025}, its API (to read
# what arrived) on localhost:${MAILPIT_API_PORT:-8025}.
set -euo pipefail
# shellcheck source=scripts/docker-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/docker-lib.sh"
SMTP="${MAILPIT_SMTP_PORT:-1025}"
API="${MAILPIT_API_PORT:-8025}"
NAME="${MAILPIT_CONTAINER:-burrowtest-mailpit}"
MAILPIT="axllent/mailpit:latest@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721"
case "${1:-}" in
  up)
    docker rm -fv "$NAME" >/dev/null 2>&1 || true
    docker run -d --label burrow.ignore=true "${HELPER_LIMITS[@]}" --name "$NAME" -p "127.0.0.1:${SMTP}:1025" -p "127.0.0.1:${API}:8025" "$MAILPIT" >/dev/null
    for _ in $(seq 1 50); do
      curl -fs "http://127.0.0.1:${API}/api/v1/messages" >/dev/null 2>&1 && break
      sleep 0.2
    done
    ;;
  down)
    docker rm -fv "$NAME" >/dev/null 2>&1 || true
    ;;
  *) echo "usage: $0 up|down"; exit 2 ;;
esac
