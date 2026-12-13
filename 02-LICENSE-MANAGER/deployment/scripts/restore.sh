#!/bin/sh
# Restore a database dump made by backup.sh into the compose stack. Replaces ALL licence data.
# Usage (workspace root):  sh 02-LICENSE-MANAGER/deployment/scripts/restore.sh DUMP_FILE --yes
set -eu
export MSYS_NO_PATHCONV=1  # Git Bash on Windows: do not rewrite /keys into a Windows path
DUMP="${1:?dump file}"
[ "${2:-}" = "--yes" ] || { echo "Refusing to overwrite the database without --yes" >&2; exit 2; }
# Production on the website server: BT_LICENSE_COMPOSE="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml \
#   -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml" BT_LICENSE_DB_SERVICE=license-db
COMPOSE="${BT_LICENSE_COMPOSE:-docker compose -f 02-LICENSE-MANAGER/deployment/docker-compose.yml ${BT_LICENSE_ENV_FILE:+--env-file $BT_LICENSE_ENV_FILE}}"
DB="${BT_LICENSE_DB_SERVICE:-postgres}"
$COMPOSE stop license-server
$COMPOSE exec -T "$DB" psql -U bt_license -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS bt_license WITH (FORCE)" -c "CREATE DATABASE bt_license OWNER bt_license"
$COMPOSE exec -T "$DB" pg_restore -U bt_license -d bt_license --no-owner --exit-on-error < "$DUMP"
$COMPOSE start license-server
echo "restored $DUMP; check: curl -fsS http://127.0.0.1:${BT_LICENSE_HTTP_PORT:-8080}/readyz"
