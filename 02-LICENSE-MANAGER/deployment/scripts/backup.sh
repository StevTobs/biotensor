#!/bin/sh
# Back up the License Server database (and, with --with-keys, the signing-key volume).
# Usage (workspace root):
#   sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh [--with-keys] [--keep-days N] [OUT_DIR]
# The key archive contains PRIVATE signing keys: store it encrypted and separately from the database dump.
#
# BT-06.01.12 additions (all optional, old usage unchanged):
#   BT_BACKUP_GPG_RECIPIENT=<key id / email>  encrypt every file with that PUBLIC key (gpg) and delete the plain
#                                             file; the private key to decrypt stays off the server.
#   --keep-days N                             delete this script's backups in OUT_DIR older than N days.
#   Every file gets a .sha256 next to it, and OUT_DIR/LAST_BACKUP records the latest set.
set -eu
export MSYS_NO_PATHCONV=1  # Git Bash on Windows: do not rewrite /keys into a Windows path
WITH_KEYS=0
KEEP_DAYS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --with-keys) WITH_KEYS=1; shift ;;
    --keep-days) KEEP_DAYS="${2:?--keep-days needs a number}"; shift 2 ;;
    *) break ;;
  esac
done
case "$KEEP_DAYS" in ''|*[!0-9]*) [ -z "$KEEP_DAYS" ] || { echo "--keep-days must be a number" >&2; exit 2; } ;; esac
OUT="${1:-02-LICENSE-MANAGER/backups}"
# Production on the website server: BT_LICENSE_COMPOSE="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml \
#   -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml" BT_LICENSE_DB_SERVICE=license-db
COMPOSE="${BT_LICENSE_COMPOSE:-docker compose -f 02-LICENSE-MANAGER/deployment/docker-compose.yml ${BT_LICENSE_ENV_FILE:+--env-file $BT_LICENSE_ENV_FILE}}"
DB="${BT_LICENSE_DB_SERVICE:-postgres}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$OUT"
umask 077

finish() {  # $1 = file: optional encryption, then checksum
  f="$1"
  if [ -n "${BT_BACKUP_GPG_RECIPIENT:-}" ]; then
    gpg --batch --yes --trust-model always --recipient "$BT_BACKUP_GPG_RECIPIENT" --output "$f.gpg" --encrypt "$f"
    rm -f "$f"
    f="$f.gpg"
  fi
  (cd "$(dirname "$f")" && sha256sum "$(basename "$f")" > "$(basename "$f").sha256")
  echo "$f"
}

$COMPOSE exec -T "$DB" pg_dump -U bt_license -d bt_license --format=custom --no-owner > "$OUT/bt-license-$STAMP.dump"
test -s "$OUT/bt-license-$STAMP.dump"
db_file=$(finish "$OUT/bt-license-$STAMP.dump")
echo "database: $db_file"
keys_file=""
if [ "$WITH_KEYS" = 1 ]; then
  $COMPOSE exec -T license-server tar -C /keys -cf - . > "$OUT/bt-license-keys-$STAMP.tar"
  chmod 600 "$OUT/bt-license-keys-$STAMP.tar" 2>/dev/null || true
  keys_file=$(finish "$OUT/bt-license-keys-$STAMP.tar")
  if [ -n "${BT_BACKUP_GPG_RECIPIENT:-}" ]; then echo "keys (encrypted): $keys_file"
  else echo "keys (SECRET, encrypt before storing): $keys_file"; fi
fi
printf 'at=%s\ndatabase=%s\nkeys=%s\n' "$STAMP" "$(basename "$db_file")" "$(basename "${keys_file:-none}")" > "$OUT/LAST_BACKUP"

if [ -n "$KEEP_DAYS" ]; then
  find "$OUT" -maxdepth 1 -type f \( -name 'bt-license-*.dump*' -o -name 'bt-license-keys-*.tar*' \) \
    -mtime +"$KEEP_DAYS" -print -exec rm -f {} \; | sed 's/^/pruned: /'
fi
