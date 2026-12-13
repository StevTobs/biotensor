#!/bin/sh
# BT-03.01.50 — put the real SMTP account into the License Server (run ON THE SERVER, as root).
#   sudo sh /opt/biotensor/08-INFRASTRUCTURE/license-ops/set-smtp.sh
# Asks for login and password (password is not shown), keeps a backup of the old file,
# restarts only license-server and checks that it is healthy. Prints no secret values.
set -eu
DIR="${BT_SECRETS_DIR:-/opt/biotensor-secrets}"
ENVF="$DIR/license.env"
ROOT="${BT_ROOT:-/opt/biotensor}"
[ -f "$ENVF" ] || { echo "missing $ENVF — run init-secrets.sh first" >&2; exit 1; }

printf 'SMTP host [smtp-relay.brevo.com]: ';            read -r HOST; HOST=${HOST:-smtp-relay.brevo.com}
printf 'SMTP port [587]: ';                             read -r PORT; PORT=${PORT:-587}
printf 'SMTP login (e.g. xxxx@smtp-brevo.com): ';       read -r USER_
printf 'SMTP password / key (hidden): ';                if [ -t 0 ]; then stty -echo; trap "stty echo" EXIT INT; fi; read -r PASS; [ -t 0 ] && stty echo; echo
printf 'From address [no-reply@biotensor.tech]: ';      read -r FROM; FROM=${FROM:-no-reply@biotensor.tech}
[ -n "$USER_" ] && [ -n "$PASS" ] || { echo "login and password are required (nothing changed)" >&2; exit 1; }
case "$HOST$USER_$PASS$FROM" in *"'"*) echo "single quote (') is not supported in these values (nothing changed)" >&2; exit 1;; esac
case "$PORT" in *[!0-9]*|'') echo "port must be a number" >&2; exit 1;; esac

TS=$(date -u +%Y%m%dT%H%M%SZ)
umask 077
cp -p "$ENVF" "$ENVF.bak-$TS"
# Values pass through the environment, never through sed patterns, and are written single-quoted
# so Docker Compose does not expand "$" inside them.
H="$HOST" P="$PORT" U="$USER_" W="$PASS" F="$FROM" awk '
  BEGIN { split("BT_LICENSE_SMTP_HOST BT_LICENSE_SMTP_PORT BT_LICENSE_SMTP_USER BT_LICENSE_SMTP_PASSWORD BT_LICENSE_SMTP_FROM", k, " ")
          v["BT_LICENSE_SMTP_HOST"]=ENVIRON["H"]; v["BT_LICENSE_SMTP_PORT"]=ENVIRON["P"]
          v["BT_LICENSE_SMTP_USER"]=ENVIRON["U"]; v["BT_LICENSE_SMTP_PASSWORD"]=ENVIRON["W"]
          v["BT_LICENSE_SMTP_FROM"]=ENVIRON["F"] }
  { n=index($0,"="); key=(n ? substr($0,1,n-1) : "")
    if (key in v) { if (!(key in done)) print key "=\047" v[key] "\047"; done[key]=1 } else print }
  END { for (i=1;i<=5;i++) if (!(k[i] in done)) print k[i] "=\047" v[k[i]] "\047" }
' "$ENVF.bak-$TS" > "$ENVF.new"
chmod 600 "$ENVF.new"; mv "$ENVF.new" "$ENVF"
echo "updated $ENVF (old copy: $ENVF.bak-$TS)"

cd "$ROOT"
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"
$DC up -d --no-deps --force-recreate license-server
i=0
until curl -fsS -o /dev/null http://127.0.0.1:18080/healthz 2>/dev/null; do
  i=$((i+1)); [ $i -ge 30 ] && { echo "license-server not healthy after 60 s — restoring old file" >&2
    cp -p "$ENVF.bak-$TS" "$ENVF"; $DC up -d --no-deps --force-recreate license-server; exit 1; }
  sleep 2
done
echo "license-server is healthy. Test: register a real mailbox on https://www.biotensor.tech and check the email arrives."
