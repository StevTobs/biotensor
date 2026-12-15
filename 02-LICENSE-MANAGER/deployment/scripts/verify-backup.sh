#!/bin/sh
# Restore test (BT-06.01.12): restore a dump from backup.sh into a THROWAWAY PostgreSQL container and check it.
# Never touches the live database. Run it after every backup job, or at least weekly, and keep the output.
# Usage:  sh 02-LICENSE-MANAGER/deployment/scripts/verify-backup.sh DUMP_FILE[.gpg]
#   .gpg files are decrypted with the local gpg key ring (run on the machine that holds the private key).
#   A DUMP_FILE.sha256 next to the file is checked first if present.
# Exit 0 = restorable and looks sane; anything else = the backup cannot be trusted.
set -eu
export MSYS_NO_PATHCONV=1
DUMP="${1:?dump file}"
IMAGE="${BT_VERIFY_PG_IMAGE:-postgres:16-alpine}"
NAME="bt-verify-$$"
WORK=$(mktemp -d)
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT INT TERM

if [ -f "$DUMP.sha256" ]; then
  (cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" >/dev/null) || { echo "FAIL checksum mismatch: $DUMP" >&2; exit 3; }
fi
case "$DUMP" in
  *.gpg) gpg --batch --quiet --output "$WORK/db.dump" --decrypt "$DUMP" ;;
  *) cp "$DUMP" "$WORK/db.dump" ;;
esac
[ -s "$WORK/db.dump" ] || { echo "FAIL empty dump" >&2; exit 3; }

docker run -d --name "$NAME" -e POSTGRES_USER=bt_license -e POSTGRES_DB=bt_license \
  -e POSTGRES_PASSWORD="verify-$$" "$IMAGE" >/dev/null
i=0
until docker exec "$NAME" pg_isready -U bt_license -d bt_license >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { echo "FAIL throwaway database did not start" >&2; exit 4; }; sleep 1
done
sleep 1
docker exec -i "$NAME" pg_restore -U bt_license -d bt_license --no-owner --exit-on-error < "$WORK/db.dump" \
  || { echo "FAIL pg_restore" >&2; exit 5; }

q() { docker exec "$NAME" psql -U bt_license -d bt_license -tAc "$1"; }
rev=$(q "SELECT version_num FROM alembic_version")
[ -n "$rev" ] || { echo "FAIL no alembic_version" >&2; exit 6; }
keys=$(q "SELECT count(*) FROM signing_keys WHERE status = 'active'")
[ "$keys" = 1 ] || { echo "FAIL expected 1 active signing key, found $keys" >&2; exit 6; }
echo "OK $(basename "$DUMP") schema=$rev"
for t in organizations users licenses activations audit_log; do
  echo "  $t=$(q "SELECT count(*) FROM $t")"
done
echo "  latest_audit=$(q "SELECT coalesce(max(at)::text, '-') FROM audit_log")"
