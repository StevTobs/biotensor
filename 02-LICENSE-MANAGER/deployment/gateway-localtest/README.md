# ทดสอบ gateway + License Server ในเครื่อง (BT-03.01.50)

ใช้ compose ของ production จริง (`08-INFRASTRUCTURE/docker-compose*.yml`, `gateway/nginx.prod.conf`, `gateway/locations/`)
ทับด้วย `compose.localtest.yml`: port ผูก `127.0.0.1` เท่านั้น (28443 / 28081 / 18082 / 18025), ใบรับรองจาก CA ทดสอบ,
เว็บเป็นหน้า placeholder ติดป้าย SAMPLE, SMTP เป็น Mailpit (STARTTLS + ตรวจใบรับรองด้วย CA ทดสอบ) **ห้ามใช้บน server**

เตรียมโฟลเดอร์ `LT_DIR` (นอก repo) ให้มี:
`ca/ca.pem` · `certs/live/{fullchain,privkey}.pem` (CN/SAN `www.biotensor.tech`, ออกโดย CA ทดสอบ) ·
`mail/{cert,key}.pem` (SAN `mailpit`) · `html/index.html` · `license.env` (ดู `08-INFRASTRUCTURE/license.env.example`;
`SMTP_HOST=mailpit`, `SMTP_PORT=1025`, `SSL_CERT_FILE=/testca/ca.pem`) · `license-db.env`

```bash
export REPO=$PWD LT_DIR=<folder>
DC="docker compose -p bt-gw-localtest -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml \
    -f 08-INFRASTRUCTURE/docker-compose.license.yml -f 02-LICENSE-MANAGER/deployment/gateway-localtest/compose.localtest.yml"
$DC build license-server && $DC up -d license-db mailpit
$DC run --rm --entrypoint sh license-server -c "bt-license-admin migrate && bt-license-admin keys init"
$DC up -d
bash 02-LICENSE-MANAGER/deployment/gateway-localtest/smoke.sh "$LT_DIR"     # 29 ข้อ
bash 02-LICENSE-MANAGER/deployment/gateway-localtest/failure.sh "$LT_DIR"   # 21 ข้อ (หยุด/เปิด mailpit, license-server, license-db)
$DC down -v                                                                 # ลบทั้งหมดเมื่อเสร็จ
```

Windows (curl Schannel): สคริปต์ใช้ `--ssl-no-revoke` เพราะ CA ทดสอบไม่มี CRL — ยังตรวจใบรับรองกับ `ca.pem`
