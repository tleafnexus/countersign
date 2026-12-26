#!/bin/sh
# Make sure the data and backup folders (host folders, usually owned by root) are writable, then run
# Countersign as the unprivileged "node" user.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR" "$BACKUP_DIR"
  chown -R node:node "$DATA_DIR" "$BACKUP_DIR" || echo "Countersign: can't change the owner of $DATA_DIR or $BACKUP_DIR"
  exec su-exec node "$@"
fi
exec "$@"
