#!/bin/sh
# Vault Server entrypoint: runs as root only long enough to prepare /data, then drops privileges.
#
# PUID/PGID select the user that owns the data (Unraid: 99/100 = nobody:users). Without them the
# image's built-in "node" user (1000:1000) is used. CLI commands work the same way:
#   docker exec -it vault-server /app/entrypoint.sh reset-password admin 'neues-passwort'
set -eu

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Only fix ownership when it does not match (a recursive chown on every start would be slow for big vaults).
  if [ "$(stat -c '%u:%g' "$DATA_DIR")" != "$PUID:$PGID" ]; then
    echo "Setze Besitzer von $DATA_DIR auf $PUID:$PGID …"
    chown -R "$PUID:$PGID" "$DATA_DIR"
  fi
  if [ -n "${MODULE_PROXY_SOCKET:-}" ]; then
    PROXY_DIR="$(dirname "$MODULE_PROXY_SOCKET")"
    mkdir -p "$PROXY_DIR"
    chown "$PUID:$PGID" "$PROXY_DIR"
    chmod 755 "$PROXY_DIR"
  fi
  # HOME must be writable for Chromium (PDF export) when running with an arbitrary UID.
  export HOME=/tmp
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --inh-caps=-all node /app/server.js "$@"
fi

# Already started as an unprivileged user (e.g. `user:` in compose): run directly.
exec node /app/server.js "$@"
