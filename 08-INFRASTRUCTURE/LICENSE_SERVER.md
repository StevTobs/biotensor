# License Server บน server เว็บไซต์ (BT-03.01.50–51)

API อยู่ที่ `https://www.biotensor.tech/api/license/` ใน Docker Compose project `biotensor` เดียวกับเว็บ

**สถานะ production (2026-12-13):** deploy แล้วจาก `main` @ `18e0d61` (บันทึกใน `/opt/biotensor/DEPLOYED_LICENSE_COMMIT`; เว็บยังเป็น `DEPLOYED_COMMIT` = `57f9f0a`) · HTTPS Let's Encrypt (หมดอายุ 2027-03-13, ต่ออายุอัตโนมัติด้วย `/etc/cron.d/biotensor-certbot`, ทดสอบ `renew --dry-run` ผ่าน) · lease key `lease-20261213-003366`, public key `T5w0M2qnueEPGfedm95v2MsQnsIelQG3owuGYxil1Dg` · SMTP = **Resend** (`smtp.resend.com:587`, โดเมน `biotensor.tech` region Tokyo, API key แบบ Sending access) ตั้งด้วย `license-ops/set-smtp.sh` 2026-12-13 ทดสอบส่งอีเมลยืนยันถึง `delivered@resend.dev` สำเร็จ · Brevo ยืนยันเบอร์มือถือไม่ผ่าน (record DNS ของ Brevo ยังอยู่ ไม่ใช้งาน) · สำรองก่อน deploy: `/opt/biotensor-backups/opt-biotensor-20261213T124950Z.tgz`, image `biotensor-website:backup-20261213T124950Z`, DB + keys ใน `/opt/biotensor-backups/license/` (keys ต้องเข้ารหัสแล้วเก็บนอก server ด้วย) · ยังไม่ได้สร้างบัญชีเจ้าหน้าที่ (ขั้น 6)

```
Internet ──443──▶ gateway (nginx) ──┬── /              ──▶ website
                                    └── /api/license/  ──▶ license-server:8080 ──▶ license-db (network ภายใน)
```

| ไฟล์ | หน้าที่ |
|---|---|
| `docker-compose.license.yml` | เพิ่ม `license-server` + `license-db` และ mount `gateway/locations/` เข้า gateway |
| `gateway/locations/license-api.conf` | location `/api/license/` (ตัด prefix, 64 KB, ปิด admin, 503 JSON เมื่อ server ล่ม, ไม่ log token) |
| `gateway/nginx.prod.conf` | บรรทัด `include /etc/nginx/biotensor-locations/*.conf;` (ไม่มีไฟล์ = ไม่เพิ่มอะไร) |
| `license.env.example`, `license-db.env.example` | ตัวอย่างค่า — ค่าจริงอยู่ที่ `/opt/biotensor-secrets/` บน server เท่านั้น |

- ไม่เปิด port ออกนอกเครื่อง: `license-db` ไม่มี port, `license-server` ผูกเฉพาะ `127.0.0.1:18080` (Admin Dashboard ผ่าน SSH tunnel)
- `license-db` อยู่ใน network `internal` ไม่ต่อ gateway และไม่ออก Internet
- gateway resolve `license-server` ตอนมี request — License Server ล่มหรือยังไม่ติดตั้ง เว็บยังทำงานและ gateway restart ได้

## เงื่อนไขก่อน deploy production (ยังไม่ครบ)

1. HTTPS บน server ทำงานแล้ว (BT-02.01.23) — server ไม่ยอมเริ่มถ้า URL ไม่ใช่ `https://`
2. SMTP: ใช้ Resend (Brevo ยืนยันเบอร์มือถือไม่ผ่าน) — DNS ใน Cloudflare: `resend._domainkey`, `send`, `rsend` (+ record ของ Brevo ที่ไม่ได้ใช้) · ถ้ายังไม่มี SMTP key ให้ deploy ด้วยค่าชั่วคราวจาก `license-ops/init-secrets.sh` ได้ (สมัคร / ลืมรหัสผ่านตอบ 503 `BT-LIC-5504` จนกว่าจะรัน `license-ops/set-smtp.sh`)
3. ได้รับอนุมัติ deploy ในข้อความงาน

## ข้อควรระวัง: ทุกการ deploy ต้องใช้ compose ครบ 3 ไฟล์

หลังรวม branch แล้ว **ทุกคำสั่ง `up` บน server (รวมการ deploy เว็บ) ต้องมี `-f docker-compose.license.yml`** ไม่เช่นนั้น gateway จะถูกสร้างใหม่โดยไม่มี location `/api/license/` (API หายจนกว่าจะรันใหม่ครบ 3 ไฟล์) ขั้นตอน deploy เว็บใน `README.md` ต้องส่ง `02-LICENSE-MANAGER` และ `07-SHARED` ไปด้วย เพราะ `rm -rf 08-INFRASTRUCTURE` จะลบไฟล์ License ออก

```bash
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"
```

## ติดตั้งครั้งแรก

```bash
# 0) ค่าลับ (ครั้งเดียว) — นอก /opt/biotensor เพื่อไม่ให้การ deploy ลบทิ้ง
#    สร้างไฟล์ + รหัส DB สุ่ม (ไม่เขียนทับของเดิม ไม่พิมพ์ค่าลับ) — SMTP เป็นค่าชั่วคราว
sudo sh 08-INFRASTRUCTURE/license-ops/init-secrets.sh
#    ใส่ SMTP จริงเมื่อมี key (ถามทีละช่อง รหัสไม่แสดงบนจอ, สำรองไฟล์เดิม, restart เฉพาะ license-server,
#    ถ้าไม่ขึ้นใน 60 วินาทีจะคืนไฟล์เดิมให้เอง) — รันซ้ำได้ทุกครั้งที่เปลี่ยน key
sudo sh 08-INFRASTRUCTURE/license-ops/set-smtp.sh

# 1) สำรองของเดิม (รูปแบบเดียวกับ README.md)
TS=$(date -u +%Y%m%dT%H%M%SZ)
tar -czf /opt/biotensor-backups/opt-biotensor-$TS.tgz -C /opt biotensor
docker tag biotensor-website:latest biotensor-website:backup-$TS

# 2) ส่งโค้ดจาก commit ที่ทดสอบแล้ว
git archive --format=tar <commit> 01-WEBSITE 02-LICENSE-MANAGER 07-SHARED 08-INFRASTRUCTURE \
  | ssh <server> 'cd /opt/biotensor && rm -rf 01-WEBSITE 02-LICENSE-MANAGER 07-SHARED 08-INFRASTRUCTURE && tar -xf - && echo <commit> > DEPLOYED_COMMIT'

# 3) build, ฐานข้อมูล, migration, signing key (ครั้งเดียว)
cd /opt/biotensor
$DC build license-server
$DC up -d license-db
$DC run --rm --entrypoint sh license-server -c "bt-license-admin migrate && bt-license-admin keys init"
#    → จดค่า "public key (pin this in client builds)" ให้ BT-04 / BT-05

# 4) สำรอง signing key ทันที (เข้ารหัสก่อนเก็บ แยกจาก dump ฐานข้อมูล)
BT_LICENSE_COMPOSE="$DC" BT_LICENSE_DB_SERVICE=license-db sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh --with-keys /opt/biotensor-backups/license

# 5) เปิดใช้ (gateway ถูกสร้างใหม่พร้อม location ใหม่ — หยุดไม่กี่วินาที)
$DC up -d
$DC exec gateway nginx -t

# 6) บัญชีเจ้าหน้าที่ (MFA) — รหัสผ่านพิมพ์ตอนรัน
$DC exec license-server bt-license-admin create-staff --email <staff-email> --name "<ชื่อ>" --role bt_admin
```

## Deploy เวอร์ชันใหม่ (ทุกครั้ง)

```bash
TS=$(date -u +%Y%m%dT%H%M%SZ)
# 1) สำรอง: ไฟล์, image, ฐานข้อมูล (ก่อน migration ใหม่)
tar -czf /opt/biotensor-backups/opt-biotensor-$TS.tgz -C /opt biotensor
docker tag biotensor-website:latest biotensor-website:backup-$TS
docker tag biotensor-license-server:latest biotensor-license-server:backup-$TS
BT_LICENSE_COMPOSE="$DC" BT_LICENSE_DB_SERVICE=license-db sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh /opt/biotensor-backups/license
# 2) ส่งโค้ด (ข้อ 2 ด้านบน) แล้ว
$DC build license-server && $DC up -d     # entrypoint รัน migration ให้เอง
```

## Smoke test หลัง deploy (ผ่าน gateway)

```bash
A=https://www.biotensor.tech/api/license
curl -fsS $A/healthz                      # {"status":"ok"}
curl -fsS $A/readyz                       # {"status":"ready"}
curl -fsS $A/v1/releases                  # release ที่ไฟล์อยู่บน server แล้วเท่านั้น
curl -s -o /dev/null -w '%{http_code}\n' https://www.biotensor.tech/_protected_downloads/   # 404 (โหลดตรงไม่ได้)
curl -s -o /dev/null -w '%{http_code}\n' $A/v1/admin/me     # 404 (admin ไม่เปิดบนเว็บ)
curl -s -o /dev/null -w '%{http_code}\n' https://www.biotensor.tech/   # 200 (เว็บไม่กระทบ)
curl -sI $A/healthz | grep -ci strict-transport-security    # 1
```

จากนั้นสมัครด้วยอีเมลทดสอบจริง 1 บัญชี → ได้อีเมลที่ลิงก์ขึ้นต้นด้วย `https://www.biotensor.tech/account/verify/?token=` → ยืนยัน → เข้าสู่ระบบด้วย `POST /v1/auth/session` แล้วดู `Set-Cookie` มี `HttpOnly; Path=/api/license; SameSite=strict; Secure`
สคริปต์ที่ใช้ทดสอบในเครื่อง (29 + 21 ข้อ) อธิบายไว้ใน `02-LICENSE-MANAGER/docs/TEST_REPORT.md` §6

## ตัวติดตั้ง (BT-03.01.51)

ไฟล์อยู่ที่ `/opt/biotensor-releases/<product>/<version>/<ชื่อไฟล์>` (นอก `/opt/biotensor` — deploy เว็บไม่ลบ) mount แบบ read-only
เข้า gateway และ License Server ไม่มี URL สาธารณะ: ผู้ใช้ได้ไฟล์ผ่าน `/api/license/v1/downloads/<token>` ที่ใช้ครั้งเดียวเท่านั้น
(License Server ตอบ `X-Accel-Redirect: /_protected_downloads/...` → location `internal` ใน `gateway/locations/license-api.conf`)

เพิ่ม release ใหม่:

```bash
# บนเครื่องที่มีไฟล์ (ตรวจ SHA-256 ก่อน)
scp Setup.exe biotensor-prod:/opt/biotensor-releases/.incoming-Setup.exe
# บน server
D=/opt/biotensor-releases/vision-forge/<version>; mkdir -p $D
sha256sum /opt/biotensor-releases/.incoming-Setup.exe        # ต้องตรงกับค่าใน catalog/releases.v1.json
mv /opt/biotensor-releases/.incoming-Setup.exe $D/<ชื่อไฟล์>; chmod 644 $D/<ชื่อไฟล์>
```

แล้วเพิ่ม entry (`files`: platform, name, size, sha256) ใน `02-LICENSE-MANAGER/server/src/bt_license_server/catalog/releases.v1.json`
ผ่าน PR และ deploy License Server — release แสดงเมื่อไฟล์อยู่ครบและขนาดตรงเท่านั้น
ถอน release: ลบ entry (หรือย้ายไฟล์ออก) ลิงก์ที่ออกไปแล้วจะตอบ 404 `BT-LIC-4404` โดยไม่เสียลิงก์

## Rollback

| สถานการณ์ | ทำ |
|---|---|
| ติดตั้งครั้งแรกแล้วมีปัญหา | `$DC stop license-server license-db` แล้ว `docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml up -d` (gateway กลับเป็นเว็บอย่างเดียว; ข้อมูลยังอยู่ใน volume) |
| เวอร์ชันใหม่มีปัญหา (ไม่มี migration ใหม่) | `docker tag biotensor-license-server:backup-<TS> biotensor-license-server:latest && $DC up -d --no-build license-server` |
| เวอร์ชันใหม่มี migration ใหม่ | image เก่าไม่รู้จัก schema ใหม่และจะไม่เริ่ม → **restore dump ที่สำรองก่อน deploy ก่อน** แล้วค่อยสลับ image: `BT_LICENSE_COMPOSE="$DC" BT_LICENSE_DB_SERVICE=license-db sh 02-LICENSE-MANAGER/deployment/scripts/restore.sh <dump> --yes` (ข้อมูลหลังเวลาสำรองหาย — แจ้งเจ้าของก่อน) |
| ไฟล์ config / gateway เสีย | `tar -xzf /opt/biotensor-backups/opt-biotensor-<TS>.tgz -C /opt` แล้ว `$DC up -d` |

## Admin Dashboard (เจ้าหน้าที่เท่านั้น)

```bash
ssh -N -L 28080:127.0.0.1:18080 <server>  # แล้วเปิด http://127.0.0.1:28080/admin/ ในเครื่องตัวเอง
```
ใช้ port ฝั่งเครื่องตัวเองเป็น `28080` (ไม่ใช่ 18080) — เครื่องนักพัฒนามักมี License Server ทดสอบ (`deployment/docker-compose.yml`) ผูก `127.0.0.1:18080` อยู่แล้ว ถ้าใช้ 18080 เบราว์เซอร์จะไปเจอตัวทดสอบในเครื่องแทน production และล็อกอินไม่ผ่าน

**บัญชีเจ้าหน้าที่ production (2026-12-13):** `biotensor838+admin@gmail.com` สิทธิ์ `bt_admin` + MFA (แยกจากบัญชีลูกค้าทดสอบ `biotensor838@gmail.com`) · ถ้าส่งรหัสผ่านให้ `create-staff` ผ่าน `BT_LICENSE_NEW_STAFF_PASSWORD` จากไฟล์ที่สร้างบน Windows ให้ตัด `\r` ก่อน (`tr -d '\r'`) ไม่เช่นนั้นรหัสที่บันทึกจะมี `\r` ติดท้ายและล็อกอินไม่ผ่าน
cookie ของ admin ตั้ง `Secure` จึงต้องใช้ผ่าน HTTPS หรือ browser ที่ยอม `Secure` บน `127.0.0.1` (Chrome / Firefox ยอม)
