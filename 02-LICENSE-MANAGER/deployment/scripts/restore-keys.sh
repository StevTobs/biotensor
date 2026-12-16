#!/bin/sh
# Put a signing-key archive from `backup.sh --with-keys` back into the key volume (BT-06.01.13, disaster recovery).
# Usage (workspace root):  sh 02-LICENSE-MANAGER/deployment/scripts/restore-keys.sh KEYS_FILE[.tar|.tar.gpg] --yes
# Run BEFORE starting license-server on a new server, so it signs with the same key clients already trust.
# Existing files with the same name in the volume are overwritten; other files are kept.
set -eu
export MSYS_NO_PATHCONV=1
ARCHIVE="${1:?keys archive}"
[ "${2:-}" = "--yes" ] || { echo "Refusing to write private keys without --yes" >&2; exit 2; }
COMPOSE="${BT_LICENSE_COMPOSE:-docker compose -f 02-LICENSE-MANAGER/deployment/docker-compose.yml ${BT_LICENSE_ENV_FILE:+--env-file $BT_LICENSE_ENV_FILE}}"
SERVICE="${BT_LICENSE_SERVER_SERVICE:-license-server}"
if [ -f "$ARCHIVE.sha256" ]; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum -c "$(basename "$ARCHIVE").sha256" >/dev/null) || { echo "checksum mismatch: $ARCHIVE" >&2; exit 3; }
fi
case "$ARCHIVE" in
  *.gpg) gpg --batch --quiet --decrypt "$ARCHIVE" ;;
  *) cat "$ARCHIVE" ;;
esac | $COMPOSE run --rm --no-deps -T --entrypoint sh "$SERVICE" -c 'umask 077 && tar -C /keys -xf - && ls /keys'
