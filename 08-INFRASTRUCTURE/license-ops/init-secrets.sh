#!/bin/sh
# BT-03.01.50 — create the License Server secret files ON THE SERVER (run once, as root).
# Generates a random database password. SMTP starts as a placeholder that cannot resolve, so the
# server boots and email endpoints answer 503 BT-LIC-5504 until set-smtp.sh is run.
# Never overwrites existing files. Prints no secret values.
set -eu
DIR="${BT_SECRETS_DIR:-/opt/biotensor-secrets}"
umask 077
install -d -m 700 "$DIR"
if [ -e "$DIR/license.env" ] || [ -e "$DIR/license-db.env" ]; then
  echo "refusing: $DIR/license.env or license-db.env already exists (nothing changed)" >&2
  exit 1
fi
PW=$(openssl rand -hex 24)
printf 'POSTGRES_PASSWORD=%s\n' "$PW" > "$DIR/license-db.env"
cat > "$DIR/license.env" <<ENV
BT_LICENSE_DATABASE_URL=postgresql+psycopg://bt_license:${PW}@license-db:5432/bt_license
BT_LICENSE_PUBLIC_BASE_URL=https://www.biotensor.tech
BT_LICENSE_API_BASE_URL=https://www.biotensor.tech/api/license
BT_LICENSE_COOKIE_PATH=/api/license
BT_LICENSE_COOKIE_SECURE=true
BT_LICENSE_TRUSTED_PROXY_COUNT=1
# Placeholder until the real provider is set with set-smtp.sh
BT_LICENSE_SMTP_HOST=smtp-not-configured.invalid
BT_LICENSE_SMTP_PORT=587
BT_LICENSE_SMTP_USER=
BT_LICENSE_SMTP_PASSWORD=
BT_LICENSE_SMTP_FROM=no-reply@biotensor.tech
BT_LICENSE_DOWNLOAD_BASE_URL=
ENV
chmod 600 "$DIR/license.env" "$DIR/license-db.env"
echo "created $DIR/license.env and $DIR/license-db.env (mode 600). SMTP is a placeholder: run set-smtp.sh later."
