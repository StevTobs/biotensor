#!/bin/bash
# Usage: REPO=<workspace root> LT_DIR=<folder with ca/ certs/ mail/ html/ *.env> bash smoke.sh "$LT_DIR"
K="$(cd "$(dirname "$0")" && pwd)"
# Smoke test through the gateway (local test stack). Prints PASS/FAIL per check.
S="$1"; H=https://www.biotensor.tech:28443; A=$H/api/license
C="curl -s --ssl-no-revoke --resolve www.biotensor.tech:28443:127.0.0.1 --cacert $S/ca/ca.pem"
J="$S/cookies.txt"; rm -f "$J"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (expected $3, got $2)"; fail=$((fail+1)); fi; }
code() { $C -o /dev/null -w '%{http_code}' "$@"; }
mail_link() { python "$K/mail_link.py"; }

check "http redirects to https" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1:28081/api/license/healthz)" "301 https://www.biotensor.tech/api/license/healthz"
check "website still served" "$(code $H/)" "200"
check "healthz via gateway" "$($C $A/healthz)" '{"status":"ok"}'
check "readyz via gateway" "$($C $A/readyz)" '{"status":"ready"}'
check "catalog via gateway" "$(code $A/v1/catalog)" "200"
check "releases empty" "$($C $A/v1/releases)" '{"releases":[]}'
check "HSTS on API responses" "$($C -D - -o /dev/null $A/healthz | grep -ci '^strict-transport-security')" "1"
check "no CORS header" "$($C -D - -o /dev/null -H 'Origin: https://evil.example' $A/v1/catalog | grep -ci '^access-control-allow')" "0"
check "admin dashboard not public" "$(code $A/admin/)" "404"
check "admin API not public" "$(code $A/v1/admin/me)" "404"
check "openapi docs off in production" "$(code $A/docs)" "404"
check "64k body limit at gateway" "$(head -c 70000 /dev/zero | tr '\0' 'a' | $C -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- $A/v1/accounts)" "413"

E="smoke-$(date +%s)@example.com"; P="sample-pass-$RANDOM-ok"
REG="{\"email\":\"$E\",\"password\":\"$P\",\"name\":\"Sample Smoke\",\"organization\":\"Sample Org\",\"phone\":\"0812345678\",\"accept_terms_version\":\"sample\"}"
check "register via gateway" "$(code -H 'Content-Type: application/json' -d "$REG" $A/v1/accounts)" "202"
sleep 1; LINK=$(mail_link | tr -d "\r")
check "verify link points to website page" "$(echo "$LINK" | grep -cE '^https://www\.biotensor\.tech/account/verify/\?token=[A-Za-z0-9_-]{40,}$')" "1"
TOKEN=${LINK#*token=}
check "verify page loads" "$(code "$H/account/verify/?token=$TOKEN")" "200"
check "unverified cannot sign in" "$($C -H 'Content-Type: application/json' -d "{\"email\":\"$E\",\"password\":\"$P\"}" $A/v1/auth/session | python -c 'import sys,json;print(json.load(sys.stdin)["code"])')" "BT-LIC-1403"
check "verify via gateway" "$(code -H 'Content-Type: application/json' -d "{\"token\":\"$TOKEN\"}" $A/v1/accounts/verify-email)" "204"
check "verify again = already used" "$($C -H 'Content-Type: application/json' -d "{\"token\":\"$TOKEN\"}" $A/v1/accounts/verify-email | python -c 'import sys,json;print(json.load(sys.stdin)["code"])')" "BT-LIC-0403"
HDR=$($C -D - -o "$S/login.json" -c "$J" -H 'Content-Type: application/json' -H 'X-Forwarded-For: 203.0.113.99' -d "{\"email\":\"$E\",\"password\":\"$P\"}" $A/v1/auth/session)
check "web sign-in 200" "$(echo "$HDR" | head -1 | tr -d '\r' | awk '{print $2}')" "200"
SC=$(echo "$HDR" | grep -i '^set-cookie: bt_session=' | tr -d '\r')
for attr in "HttpOnly" "Secure" "SameSite=strict" "Path=/api/license"; do check "cookie $attr" "$(echo "$SC" | grep -ci "$attr")" "1"; done
CSRF=$(python -c "import json;print(json.load(open('$S/login.json'))['csrf_token'])" | tr -d '\r')
check "session token not in body" "$(grep -cF -e "$(echo "$SC" | sed 's/.*bt_session=\([^;]*\).*/\1/')" -- "$S/login.json")" "0"
check "me with cookie" "$($C -b "$J" $A/v1/me | python -c 'import sys,json;print(json.load(sys.stdin)["email"])')" "$E"
check "download without CSRF refused" "$(code -b "$J" -H 'Content-Type: application/json' -d '{"product":"vision-forge","version":"1.0.0"}' $A/v1/downloads)" "403"
check "download: no release yet" "$($C -b "$J" -H "X-CSRF-Token: $CSRF" -H 'Content-Type: application/json' -d '{"product":"vision-forge","version":"1.0.0"}' $A/v1/downloads | python -c 'import sys,json;print(json.load(sys.stdin)["code"])')" "BT-LIC-4404"
check "sign out" "$(code -b "$J" -c "$J" -X DELETE -H "X-CSRF-Token: $CSRF" $A/v1/auth/session)" "204"
check "me after sign out" "$(code -b "$J" $A/v1/me)" "401"
echo "TOTAL pass=$pass fail=$fail"
echo "EMAIL=$E"
