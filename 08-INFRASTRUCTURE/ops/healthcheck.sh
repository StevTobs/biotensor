#!/bin/sh
# External health check for the website and License Server (BT-06.01.11). Run from cron on the server
# or, better, from a second machine so an outage of the whole server is noticed too.
#
#   BT_SITE_URL=https://www.biotensor.tech BT_LICENSE_URL=https://www.biotensor.tech/api/license \
#   BT_ALERT_WEBHOOK=https://... sh 08-INFRASTRUCTURE/ops/healthcheck.sh
#
# Checks: website answers, License API /healthz and /readyz, TLS certificate days left, local disk use.
# Exit 0 = all ok, 1 = a check failed. Alerts only when the overall state changes (no alert storm), through
# BT_ALERT_WEBHOOK (JSON POST, e.g. a chat incoming webhook) and/or BT_ALERT_EMAIL (needs `mail`).
# No secrets in this file: the webhook URL comes from the environment / cron file outside Git.
set -u
SITE="${BT_SITE_URL:-https://www.biotensor.tech}"
API="${BT_LICENSE_URL:-$SITE/api/license}"
CERT_WARN_DAYS="${BT_CERT_WARN_DAYS:-14}"
DISK_WARN_PCT="${BT_DISK_WARN_PCT:-85}"
STATE="${BT_HEALTH_STATE:-/var/tmp/biotensor-health.state}"
TIMEOUT="${BT_HEALTH_TIMEOUT:-10}"
problems=""

fail() { problems="${problems}- $1
"; }

# HTTP status only (000 = no answer). curl's exit code is ignored: some builds cannot write to /dev/null.
code() { c=$(curl -s -o /dev/null -w '%{http_code}' --max-time "$TIMEOUT" "$1" 2>/dev/null); printf '%s\n' "${c:-000}" | cut -c1-3; }

[ "$(code "$SITE/")" = 200 ] || fail "website $SITE/ ไม่ตอบ 200"
[ "$(code "$API/healthz")" = 200 ] || fail "License API $API/healthz ไม่ตอบ 200 (process ล่ม?)"
ready=$(code "$API/readyz")
[ "$ready" = 200 ] || fail "License API $API/readyz ตอบ $ready (ฐานข้อมูลหรือกุญแจลงลายเซ็นมีปัญหา)"

case "$SITE" in
  https://*)
    host=$(echo "$SITE" | sed -e 's#https://##' -e 's#/.*##')
    end=$(echo | openssl s_client -servername "$host" -connect "$host:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
    if [ -n "$end" ]; then
      left=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
      [ "$left" -ge "$CERT_WARN_DAYS" ] || fail "ใบรับรอง TLS ของ $host เหลือ $left วัน (certbot ต่ออายุไม่สำเร็จ?)"
    else
      fail "อ่านใบรับรอง TLS ของ $host ไม่ได้"
    fi ;;
esac

if [ -z "${BT_SKIP_DISK:-}" ]; then
  used=$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')
  [ "${used:-0}" -lt "$DISK_WARN_PCT" ] || fail "ดิสก์ / ใช้ไป ${used}% (backup / log / docker image เต็ม?)"
fi

now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if [ -z "$problems" ]; then state=ok; else state=fail; fi
previous=$(cat "$STATE" 2>/dev/null || echo unknown)
echo "$state" > "$STATE" 2>/dev/null || true

if [ "$state" != "$previous" ] && [ "$previous" != unknown -o "$state" = fail ]; then
  if [ "$state" = ok ]; then msg="BIOTENSOR กลับมาปกติ ($now)"; else msg="BIOTENSOR health check ไม่ผ่าน ($now)
$problems"; fi
  if [ -n "${BT_ALERT_WEBHOOK:-}" ]; then
    body=$(printf '%s' "$msg" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | awk '{printf "%s\\n", $0}')
    curl -s --max-time "$TIMEOUT" -H 'Content-Type: application/json' -d "{\"text\":\"$body\"}" "$BT_ALERT_WEBHOOK" >/dev/null || true
  fi
  if [ -n "${BT_ALERT_EMAIL:-}" ] && command -v mail >/dev/null 2>&1; then
    printf '%s\n' "$msg" | mail -s "BIOTENSOR health: $state" "$BT_ALERT_EMAIL" || true
  fi
fi

if [ "$state" = ok ]; then echo "ok $now"; exit 0; fi
printf 'FAIL %s\n%s' "$now" "$problems" >&2
exit 1
