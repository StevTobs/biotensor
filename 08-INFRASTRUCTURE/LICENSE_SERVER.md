# License Server บน server เว็บไซต์ (BT-03.01.50–51)

API อยู่ที่ `https://www.biotensor.tech/api/license/` ใน Docker Compose project `biotensor` เดียวกับเว็บ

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
2. มีผู้ให้บริการ SMTP (port 587 + STARTTLS, ตรวจใบรับรอง) — server ไม่ยอมเริ่มถ้าไม่ตั้ง SMTP
3. ได้รับอนุมัติ deploy ในข้อความงาน

## ข้อควรระวัง: ทุกการ deploy ต้องใช้ compose ครบ 3 ไฟล์

หลังรวม branch แล้ว **ทุกคำสั่ง `up` บน server (รวมการ deploy เว็บ) ต้องมี `-f docker-compose.license.yml`** ไม่เช่นนั้น gateway จะถูกสร้างใหม่โดยไม่มี location `/api/license/` (API หายจนกว่าจะรันใหม่ครบ 3 ไฟล์) ขั้นตอน deploy เว็บใน `README.md` ต้องส่ง `02-LICENSE-MANAGER` และ `07-SHARED` ไปด้วย เพราะ `rm -rf 08-INFRASTRUCTURE` จะลบไฟล์ License ออก

```bash
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"
```

## ติดตั้งครั้งแรก

```bash
# 0) ค่าลับ (ครั้งเดียว) — นอก /opt/biotensor เพื่อไม่ให้การ deploy ลบทิ้ง
sudo install -d -m 700 /opt/biotensor-secrets
sudo cp 08-INFRASTRUCTURE/license.env.example    /opt/biotensor-secrets/license.env      # แล้วแก้ค่า <...>
sudo cp 08-INFRASTRUCTURE/license-db.env.example /opt/biotensor-secrets/license-db.env   # รหัส DB สุ่มใหม่: openssl rand -hex 24
sudo chmod 600 /opt/biotensor-secrets/*.env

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
curl -fsS $A/v1/releases                  # {"releases":[]}
curl -s -o /dev/null -w '%{http_code}\n' $A/v1/admin/me     # 404 (admin ไม่เปิดบนเว็บ)
curl -s -o /dev/null -w '%{http_code}\n' https://www.biotensor.tech/   # 200 (เว็บไม่กระทบ)
curl -sI $A/healthz | grep -ci strict-transport-security    # 1
```

จากนั้นสมัครด้วยอีเมลทดสอบจริง 1 บัญชี → ได้อีเมลที่ลิงก์ขึ้นต้นด้วย `https://www.biotensor.tech/account/verify/?token=` → ยืนยัน → เข้าสู่ระบบด้วย `POST /v1/auth/session` แล้วดู `Set-Cookie` มี `HttpOnly; Path=/api/license; SameSite=strict; Secure`
สคริปต์ที่ใช้ทดสอบในเครื่อง (29 + 21 ข้อ) อธิบายไว้ใน `02-LICENSE-MANAGER/docs/TEST_REPORT.md` §6

## Rollback

| สถานการณ์ | ทำ |
|---|---|
| ติดตั้งครั้งแรกแล้วมีปัญหา | `$DC stop license-server license-db` แล้ว `docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml up -d` (gateway กลับเป็นเว็บอย่างเดียว; ข้อมูลยังอยู่ใน volume) |
| เวอร์ชันใหม่มีปัญหา (ไม่มี migration ใหม่) | `docker tag biotensor-license-server:backup-<TS> biotensor-license-server:latest && $DC up -d --no-build license-server` |
| เวอร์ชันใหม่มี migration ใหม่ | image เก่าไม่รู้จัก schema ใหม่และจะไม่เริ่ม → **restore dump ที่สำรองก่อน deploy ก่อน** แล้วค่อยสลับ image: `BT_LICENSE_COMPOSE="$DC" BT_LICENSE_DB_SERVICE=license-db sh 02-LICENSE-MANAGER/deployment/scripts/restore.sh <dump> --yes` (ข้อมูลหลังเวลาสำรองหาย — แจ้งเจ้าของก่อน) |
| ไฟล์ config / gateway เสีย | `tar -xzf /opt/biotensor-backups/opt-biotensor-<TS>.tgz -C /opt` แล้ว `$DC up -d` |

## Admin Dashboard (เจ้าหน้าที่เท่านั้น)

```bash
ssh -L 18080:127.0.0.1:18080 <server>     # แล้วเปิด http://127.0.0.1:18080/admin/ ในเครื่องตัวเอง
```
cookie ของ admin ตั้ง `Secure` จึงต้องใช้ผ่าน HTTPS หรือ browser ที่ยอม `Secure` บน `127.0.0.1` (Chrome / Firefox ยอม)
