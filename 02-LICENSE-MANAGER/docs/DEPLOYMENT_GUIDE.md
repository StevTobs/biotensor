# BT-03 — Deployment Guide

> **Production deploy ยังไม่ได้รับอนุญาต** ขั้นตอนนี้ใช้กับ local / staging เท่านั้น · ทดสอบจริงแล้วบน Docker Desktop (Windows 11) — ดู `TEST_REPORT.md` §4

ทุกคำสั่งรันจาก root ของ workspace

## 1. ติดตั้งครั้งแรก (local / staging)

```sh
cp 02-LICENSE-MANAGER/deployment/.env.example 02-LICENSE-MANAGER/deployment/.env   # git-ignored
# แก้ .env: BT_LICENSE_DB_PASSWORD (สุ่มใหม่เสมอ), BT_LICENSE_ENV=local|staging,
# staging: COOKIE_SECURE=true, SMTP_*, PUBLIC_BASE_URL=https://…, TRUSTED_PROXY_COUNT=1 (หลัง gateway)

C="docker compose -f 02-LICENSE-MANAGER/deployment/docker-compose.yml --env-file 02-LICENSE-MANAGER/deployment/.env"
$C build
$C up -d
curl -fsS http://127.0.0.1:8080/readyz          # {"status":"ready"}
```

- Container `license-server` รัน migration อัตโนมัติตอนเริ่ม · `local` สร้าง signing key ให้เอง · **staging / production ไม่สร้าง key เอง** และจะไม่ยอมเริ่มถ้าไม่มี key:
  ```sh
  $C run --rm --entrypoint bt-license-admin license-server keys init
  ```
- ดู public key ที่ต้องฝังในแอป: `$C exec license-server bt-license-admin keys list`
- สร้างผู้ดูแล (ไม่มี default password): `$C exec -it license-server bt-license-admin create-staff --email admin@example.com --name "Admin" --role bt_admin` → ตั้งรหัสผ่าน (อย่างน้อย 10 ตัวอักษร) แล้วสแกน TOTP URI ที่แสดงครั้งเดียวด้วยแอป Authenticator
- Admin Dashboard: `http://127.0.0.1:8080/admin/`

**สิ่งที่ compose ตั้งไว้:** เปิด port เฉพาะ `127.0.0.1` (ให้ gateway เป็นด่านหน้า) · PostgreSQL อยู่ใน network ภายใน ไม่เปิด port · container ไม่ใช่ root (uid 10001), read-only filesystem, `cap_drop: ALL`, `no-new-privileges` · healthcheck `/readyz` · volume `pgdata` (ข้อมูล) และ `keys` (private key, 0600)

## 2. Gateway / HTTPS

Server ต้องอยู่หลัง reverse proxy ที่ทำ TLS · ตั้ง `BT_LICENSE_TRUSTED_PROXY_COUNT=1` เพื่อให้ rate limit อ่าน IP จริงจาก `X-Forwarded-For`

**Production บน server เดียวกับเว็บ (BT-03.01.50):** ใช้ `08-INFRASTRUCTURE/docker-compose.license.yml` + `gateway/locations/license-api.conf` (path `/api/license/` บนโดเมนเว็บ) — ขั้นตอน backup / deploy / smoke test / rollback อยู่ที่ [`08-INFRASTRUCTURE/LICENSE_SERVER.md`](../../08-INFRASTRUCTURE/LICENSE_SERVER.md) · `deployment/gateway-snippet.nginx.conf` เป็นแบบ subdomain แยก (ไม่ได้ใช้)

## 3. Backup / Restore

```sh
sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh               # DB dump
sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh --with-keys   # + private keys (เข้ารหัสและเก็บแยก!)
sh 02-LICENSE-MANAGER/deployment/scripts/restore.sh <dump> --yes # แทนที่ข้อมูลทั้งหมด
sh 02-LICENSE-MANAGER/deployment/scripts/verify-backup.sh <dump>  # ทดสอบ restore ใน container ชั่วคราว (BT-06.01.12)
```

รายละเอียดการเข้ารหัส, การเก็บรักษา และการทดสอบ restore: [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) ·
แผนกู้ระบบเมื่อเกิดเหตุร้ายแรง: [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)

ตั้ง `BT_LICENSE_ENV_FILE=02-LICENSE-MANAGER/deployment/.env` ถ้าใช้ไฟล์ env · **ถ้าเสีย signing key = lease ที่ออกไปแล้วตรวจไม่ผ่านกับ key ใหม่** ต้อง backup volume `keys` ทุกครั้งที่ rotate

แนะนำ: backup DB รายวัน เก็บ 30 วัน · ทดสอบ restore ทุกเดือน

## 4. อัปเดตเวอร์ชันและ Rollback

```sh
sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh               # 1) backup ก่อนทุกครั้ง
BT_LICENSE_IMAGE_TAG=<new> $C build && BT_LICENSE_IMAGE_TAG=<new> $C up -d   # 2) migration รันเอง
curl -fsS http://127.0.0.1:8080/readyz                            # 3) smoke test
```

**Rollback:** `BT_LICENSE_IMAGE_TAG=<old> $C up -d` · ถ้ารุ่นใหม่มี migration ที่รุ่นเก่าไม่รู้จัก ให้ restore dump จากข้อ 1 (migration 0001–0002 ทดสอบ downgrade แล้ว แต่การ downgrade ข้อมูลจริงให้ใช้ restore)

## 5. Key rotation

```sh
$C exec license-server bt-license-admin keys rotate   # key ใหม่รับรองโดย key เดิม; เดิม → retiring
sh 02-LICENSE-MANAGER/deployment/scripts/backup.sh --with-keys
```

แอปรุ่นเก่ายังใช้ได้ (SDK ตรวจ chain การรับรอง) · ฝัง key ใหม่ใน release ถัดไป

## 6. ตรวจหลัง Deploy (Smoke test)

1. `GET /healthz` = 200 และ `GET /readyz` = 200
2. `$C logs license-server` ไม่มี error และไม่มีรหัสผ่าน / token (log เป็น JSON และ redact ฟิลด์ลับ)
3. Test client: `uv run --directory 02-LICENSE-MANAGER bt-license-test-client --server http://127.0.0.1:8080 --store var/tc/forge.json --trust-server-keys trial --email …` (รหัสผ่านจาก prompt หรือ `BT_TEST_CLIENT_PASSWORD`; บัญชีต้องยืนยันอีเมลแล้ว) → state `active`
4. `GET /admin/` = 200 และ login ด้วย staff + TOTP ได้
5. `GET /v1/admin/stats` โดยไม่มี session = 401

## 7. ปิดระบบ

`$C down` (ข้อมูลอยู่ใน volume) · `$C down -v` **ลบข้อมูลและ key ทั้งหมด** — ใช้กับเครื่องทดสอบเท่านั้น
