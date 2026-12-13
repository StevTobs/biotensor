#!/bin/sh
# Container start: apply migrations, create keys only for local development, then serve.
set -eu

bt-license-admin migrate

if [ "${BT_LICENSE_ENV:-local}" = "local" ]; then
  # Local development convenience only. Staging / production keys are created once by an operator
  # (`bt-license-admin keys init`) and kept in the secret store / backed-up key volume.
  bt-license-admin keys init
elif [ -z "$(ls -A "${BT_LICENSE_KEYS_DIR:-/keys}" 2>/dev/null)" ]; then
  echo "No signing keys in ${BT_LICENSE_KEYS_DIR:-/keys}. Run: bt-license-admin keys init (see DEPLOYMENT_GUIDE.md)" >&2
  exit 1
fi

exec uvicorn bt_license_server.app:create_app --factory --host 0.0.0.0 --port 8080 \
  --no-access-log --no-server-header --timeout-graceful-shutdown 20
