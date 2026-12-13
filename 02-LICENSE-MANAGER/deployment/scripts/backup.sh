#!/bin/sh
# Back up the License Server database (and, with --with-keys, the signing-key volume).
# Usage (workspace root):  sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh [--with-keys] [OUT_DIR]
# The key archive contains PRIVATE signing keys: store it encrypted and separately from the database dump.
set -eu
export MSYS_NO_PATHCONV=1  # Git Bash on Windows: do not rewrite /keys into a Windows path
WITH_KEYS=0
if [ "${1:-}" = "--with-keys" ]; then WITH_KEYS=1; shift; fi
OUT="${1:-02-LICENSE-MANAGER/backups}"
# Production on the website server: BT_LICENSE_COMPOSE="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml \
#   -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml" BT_LICENSE_DB_SERVICE=license-db
COMPOSE="${BT_LICENSE_COMPOSE:-docker compose -f 02-LICENSE-MANAGER/deployment/docker-compose.yml ${BT_LICENSE_ENV_FILE:+--env-file $BT_LICENSE_ENV_FILE}}"
DB="${BT_LICENSE_DB_SERVICE:-postgres}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$OUT"
$COMPOSE exec -T "$DB" pg_dump -U bt_license -d bt_license --format=custom --no-owner > "$OUT/bt-license-$STAMP.dump"
test -s "$OUT/bt-license-$STAMP.dump"
echo "database: $OUT/bt-license-$STAMP.dump"
if [ "$WITH_KEYS" = 1 ]; then
  $COMPOSE exec -T license-server tar -C /keys -cf - . > "$OUT/bt-license-keys-$STAMP.tar"
  chmod 600 "$OUT/bt-license-keys-$STAMP.tar" 2>/dev/null || true
  echo "keys (SECRET, encrypt before storing): $OUT/bt-license-keys-$STAMP.tar"
fi
