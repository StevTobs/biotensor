#!/bin/bash
# Usage: REPO=<workspace root> LT_DIR=<folder with ca/ certs/ mail/ html/ *.env> bash failure.sh "$LT_DIR"
K="$(cd "$(dirname "$0")" && pwd)"
S="$1"; H=https://www.biotensor.tech:28443; A=$H/api/license
C="curl -s --ssl-no-revoke --resolve www.biotensor.tech:28443:127.0.0.1 --cacert $S/ca/ca.pem"
cd "${REPO:?set REPO to the workspace root}"
DC="docker compose -p bt-gw-localtest -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml -f $K/compose.localtest.yml"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (expected $3, got $2)"; fail=$((fail+1)); fi; }
code() { $C -o /dev/null -w '%{http_code}' "$@"; }
reg() { echo "{\"email\":\"$1\",\"password\":\"sample-pass-long-1\",\"name\":\"Sample\",\"organization\":\"Sample Org\",\"phone\":\"0812345678\",\"accept_terms_version\":\"sample\"}"; }
psql() { $DC exec -T license-db psql -U bt_license -d bt_license -tAc "$1" | tr -d '\r'; }

# 1. spoofed X-Forwarded-For is not trusted (gateway overwrites it)
IP=$(psql "SELECT actor_ip FROM audit_log WHERE action='account.login' ORDER BY id DESC LIMIT 1")
check "audit IP is the real client, not the spoofed 203.0.113.99" "$([ -n "$IP" ] && [ "$IP" != "203.0.113.99" ] && echo ok)" "ok"

# 2. SMTP down -> 503 BT-LIC-5504, nothing saved; back up -> retry works
$DC stop mailpit >/dev/null 2>&1
E="smtpdown-$(date +%s)@example.com"
R=$($C -D - -H 'Content-Type: application/json' -d "$(reg $E)" $A/v1/accounts | tr -d '\r')
check "SMTP down: 503" "$(echo "$R" | head -1 | awk '{print $2}')" "503"
check "SMTP down: BT-LIC-5504" "$(echo "$R" | tail -1 | python -c 'import sys,json;print(json.load(sys.stdin)["code"])' | tr -d '\r')" "BT-LIC-5504"
check "SMTP down: Retry-After" "$(echo "$R" | grep -i '^retry-after:' | awk '{print $2}')" "60"
check "SMTP down: no user saved" "$(psql "SELECT count(*) FROM users WHERE email='$E'")" "0"
$DC start mailpit >/dev/null 2>&1; sleep 3
check "SMTP back: retry 202" "$(code -H 'Content-Type: application/json' -d "$(reg $E)" $A/v1/accounts)" "202"
check "SMTP back: one user" "$(psql "SELECT count(*) FROM users WHERE email='$E'")" "1"
check "repeat submit: still 202, still one user" "$(code -H 'Content-Type: application/json' -d "$(reg $E)" $A/v1/accounts)/$(psql "SELECT count(*) FROM users WHERE email='$E'")" "202/1"

# 3. License Server down -> gateway answers JSON 503, website unaffected, gateway restarts fine
$DC stop license-server >/dev/null 2>&1
R=$($C -D - $A/v1/me | tr -d '\r')
check "server down: 503 from gateway" "$(echo "$R" | head -1 | awk '{print $2}')" "503"
check "server down: problem JSON BT-LIC-5503" "$(echo "$R" | tail -1 | python -c 'import sys,json;print(json.load(sys.stdin)["code"])' | tr -d '\r')" "BT-LIC-5503"
check "server down: content type" "$(echo "$R" | grep -ci '^content-type: application/problem+json')" "1"
check "server down: website still 200" "$(code $H/)" "200"
$DC restart gateway >/dev/null 2>&1; sleep 2
check "server down: gateway restarts and serves website" "$(code $H/)" "200"
$DC start license-server >/dev/null 2>&1
for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' bt-gw-localtest-license-server-1)" = healthy ] && break; sleep 2; done
check "server back: readyz" "$($C $A/readyz)" '{"status":"ready"}'

# 4. database down -> 503 from the server (not 500), back -> ready
$DC stop license-db >/dev/null 2>&1
check "db down: register 503" "$(code -H 'Content-Type: application/json' -d "$(reg dbdown@example.com)" $A/v1/accounts)" "503"
check "db down: readyz 503" "$(code $A/readyz)" "503"
$DC start license-db >/dev/null 2>&1; sleep 6
check "db back: readyz 200" "$(code $A/readyz)" "200"

# 5. rate limit per real IP cannot be bypassed with X-Forwarded-For
last=""; for i in $(seq 1 12); do last=$(code -H "X-Forwarded-For: 198.51.100.$i" -H 'Content-Type: application/json' -d "$(reg rl$i-$(date +%s)@example.com)" $A/v1/accounts); [ "$last" = 429 ] && break; done
check "register rate limit hits 429 despite rotating X-Forwarded-For" "$last" "429"

# 6. tokens and passwords are not in logs
$C -o /dev/null "$H/account/verify/?token=LOGCHECKTOKEN1234567890abcdefghijklmnopqrstu"
sleep 1
check "verify-page token not in gateway log" "$(docker logs bt-gw-localtest-gateway-1 2>&1 | grep -c LOGCHECKTOKEN)" "0"
check "password not in license-server log" "$(docker logs bt-gw-localtest-license-server-1 2>&1 | grep -c 'sample-pass')" "0"
check "no stack trace in license-server log" "$(docker logs bt-gw-localtest-license-server-1 2>&1 | grep -c 'Traceback')" "0"
echo "TOTAL pass=$pass fail=$fail"
