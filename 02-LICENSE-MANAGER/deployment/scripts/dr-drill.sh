#!/bin/sh
# Disaster-recovery drill (BT-06.01.13) on a LOCAL / staging machine — never on production.
# Builds a separate compose project, creates SAMPLE data, backs it up (keys too), destroys every container and
# volume, rebuilds from the backup only, and checks that the same signing key and data came back.
# Prints the measured recovery time. Usage (workspace root):
#   sh 02-LICENSE-MANAGER/deployment/scripts/dr-drill.sh
# Env: BT_DRILL_PROJECT (bt-dr-drill), BT_DRILL_PORT (18181), BT_LICENSE_IMAGE_TAG (dr-drill),
#      BT_BACKUP_GPG_RECIPIENT (encrypt the backup like production; needs the private key here to restore).
set -eu
export MSYS_NO_PATHCONV=1
PROJECT="${BT_DRILL_PROJECT:-bt-dr-drill}"
PORT="${BT_DRILL_PORT:-18181}"
export BT_LICENSE_IMAGE_TAG="${BT_LICENSE_IMAGE_TAG:-dr-drill}"
export BT_LICENSE_HTTP_PORT="$PORT" BT_LICENSE_ENV=local
export BT_LICENSE_DB_PASSWORD="drill-$(date +%s)"   # throwaway, never stored
export BT_LICENSE_PUBLIC_BASE_URL="http://127.0.0.1:$PORT"
export BT_LICENSE_COMPOSE="docker compose -p $PROJECT -f 02-LICENSE-MANAGER/deployment/docker-compose.yml"
C="$BT_LICENSE_COMPOSE"
URL="http://127.0.0.1:$PORT"
OUT=$(mktemp -d)
cleanup() { [ -n "${BT_DRILL_KEEP:-}" ] || $C down -v >/dev/null 2>&1 || true; rm -rf "$OUT"; }
trap cleanup EXIT INT TERM

wait_ready() {
  i=0
  until [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/readyz" 2>/dev/null)" = 200 ]; do
    i=$((i + 1)); [ "$i" -lt 120 ] || { echo "FAIL server not ready" >&2; $C logs --tail 30 license-server >&2; exit 1; }; sleep 1
  done
}
q() { $C exec -T postgres psql -U bt_license -d bt_license -tAc "$1"; }

echo "== 1. build and start $PROJECT on $URL"
$C down -v >/dev/null 2>&1 || true   # leftovers of an earlier drill (old password in the volume)
$C up -d --build >/dev/null
wait_ready
curl -s -H 'Content-Type: application/json' -X POST "$URL/v1/accounts" \
  -d '{"email":"dr-drill@example.com","password":"Sample-Drill-Passw0rd!","name":"DR Drill Sample","organization":"DR Drill Sample Org","accept_terms_version":"drill"}' \
  > "$OUT/register.json"  # shell redirect: curl on Windows cannot open MSYS paths
keys_before=$(curl -s "$URL/v1/keys")
users_before=$(q "SELECT count(*) FROM users")
orgs_before=$(q "SELECT count(*) FROM organizations")
echo "   users=$users_before organizations=$orgs_before keys=$keys_before"
[ "$users_before" -ge 1 ] || { echo "FAIL sample data not created" >&2; exit 1; }

echo "== 2. backup (database + keys)"
sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh --with-keys "$OUT"
db=$(ls "$OUT"/bt-license-2*.dump* | grep -v sha256)
keys=$(ls "$OUT"/bt-license-keys-*.tar* | grep -v sha256)

echo "== 3. disaster: remove all containers and volumes"
$C down -v >/dev/null
start=$(date +%s)

echo "== 4. recover from the backup only"
$C up -d postgres >/dev/null
i=0; until $C exec -T postgres pg_isready -U bt_license -d bt_license >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 60 ] || exit 1; sleep 1; done
sleep 2
sh 02-LICENSE-MANAGER/deployment/scripts/restore-keys.sh "$keys" --yes >/dev/null
sh 02-LICENSE-MANAGER/deployment/scripts/restore.sh "$db" --yes >/dev/null
$C up -d >/dev/null
wait_ready
rto=$(( $(date +%s) - start ))

echo "== 5. check"
keys_after=$(curl -s "$URL/v1/keys")
users_after=$(q "SELECT count(*) FROM users")
orgs_after=$(q "SELECT count(*) FROM organizations")
[ "$keys_after" = "$keys_before" ] || { echo "FAIL signing keys differ after recovery" >&2; echo "$keys_after" >&2; exit 1; }
[ "$users_after" = "$users_before" ] && [ "$orgs_after" = "$orgs_before" ] || { echo "FAIL data differs" >&2; exit 1; }
[ "$(q "SELECT count(*) FROM users WHERE email = 'dr-drill@example.com'")" = 1 ] || { echo "FAIL sample account missing" >&2; exit 1; }
echo "OK drill passed: same signing key, users=$users_after organizations=$orgs_after, recovery took ${rto}s (RTO, excluding image build)"
