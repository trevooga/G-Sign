#!/bin/sh
set -eu
case "${SSH_ORIGINAL_COMMAND:-}" in
  status) exec /usr/bin/curl -fsS --max-time 5 http://127.0.0.1:8088/health ;;
  deploy\ *)
    release_sha=${SSH_ORIGINAL_COMMAND#deploy }
    case "$release_sha" in *[!0-9a-f]*|'') exit 64 ;; esac
    test "${#release_sha}" -eq 40 || exit 64
    exec /usr/bin/sudo -n /usr/local/sbin/g-sign-ci-deploy "$release_sha"
    ;;
  *) echo 'Only G-Sign deployment commands are allowed' >&2; exit 64 ;;
esac
