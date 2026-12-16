# 08-INFRASTRUCTURE (BT-10 · P1)

| ไฟล์                 | หน้าที่                                        |
| -------------------- | ---------------------------------------------- |
| `docker-compose.yml` | `gateway` (nginx :80) → `website`              |
| `gateway/nginx.conf` | reverse proxy — เพิ่ม location เมื่อมีระบบใหม่ |

รันในเครื่องจากราก workspace (HTTP อย่างเดียว สำหรับพัฒนา — production ดูหัวข้อ Deploy):

```bash
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build -d
```

**Monitoring (BT-06.01.11):** `ops/healthcheck.sh` + `ops/healthcheck.cron.example` ติดตั้งบน server แล้ว (2026-12-16) ที่ `/etc/cron.d/biotensor-health` ทุก 5 นาที log ที่ `/var/log/biotensor-health.log` · ยังไม่ได้ตั้งช่องทางแจ้งเตือน (`BT_ALERT_WEBHOOK` / `BT_ALERT_EMAIL`) — ดู [02-LICENSE-MANAGER/docs/MONITORING.md](../02-LICENSE-MANAGER/docs/MONITORING.md) · ค่าเซิร์ฟเวอร์และรหัสผ่านเก็บนอก Git

## Deploy ขึ้น production server (BT-02.01.22)

Server อยู่ที่ `/opt/biotensor` (Ubuntu + Docker Compose, project name `biotensor`) เข้าด้วย SSH key เท่านั้น ค่าเซิร์ฟเวอร์และรหัสผ่านไม่เก็บใน Git

**สถานะ production (2026-12-13):** HTTPS เปิดแล้ว (Let's Encrypt ใน `/etc/letsencrypt` ต่ออายุอัตโนมัติ) และ License Server ทำงานที่ `/api/license/` · เว็บ = `DEPLOYED_COMMIT` · License Server + infra = `DEPLOYED_LICENSE_COMMIT` · รายละเอียดใน [LICENSE_SERVER.md](LICENSE_SERVER.md)

### กติกา (ห้ามข้าม)

1. ทุกคำสั่ง `docker compose` บน server ใช้ครบ 3 ไฟล์ (`$DC` ด้านล่าง) — ใช้ไม่ครบ = gateway ถูกสร้างใหม่โดยไม่มี HTTPS และ `/api/license/`
2. deploy เว็บ = build และ up **เฉพาะ service `website`** (`--no-deps`) ห้ามสั่ง `up` ทั้ง stack โดยไม่จำเป็น
3. ห้าม `rm -rf` โฟลเดอร์ `02-LICENSE-MANAGER`, `07-SHARED`, `08-INFRASTRUCTURE` บน server · การ deploy เว็บส่งเฉพาะ `01-WEBSITE` · ถ้าต้องเปลี่ยน `08-INFRASTRUCTURE` ใช้ไฟล์จาก `main` ที่ merge แล้วเท่านั้น และนัดกับ BT-03 ก่อน
4. ห้ามแตะ `/opt/biotensor-secrets/`, volume `biotensor_license-pgdata`, `biotensor_license-keys` และ `/etc/letsencrypt` (ห้าม `down -v`, ห้าม `volume rm`, ห้ามคัดลอกค่าลับเข้า Git)
5. สำรองก่อน deploy ทุกครั้ง และตรวจผลหลัง deploy ทุกครั้ง (ข้อ 4 ในขั้นตอน)

```bash
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"
```

### Deploy เว็บ (เฉพาะ `01-WEBSITE`)

```bash
# 0) ตรวจก่อนเริ่ม (บน server)
cd /opt/biotensor && cat DEPLOYED_COMMIT DEPLOYED_LICENSE_COMMIT && $DC config -q && $DC ps

# 1) สำรอง: ไฟล์ + image เว็บ (ไม่แตะ volume / secrets / letsencrypt)
TS=$(date -u +%Y%m%dT%H%M%SZ)
tar -czf /opt/biotensor-backups/opt-biotensor-$TS.tgz -C /opt biotensor
docker tag biotensor-website:latest biotensor-website:backup-$TS

# 2) ส่งเฉพาะ 01-WEBSITE จาก commit ที่ทดสอบแล้ว (จากเครื่องที่มี repo) — แตกไฟล์ที่ที่พักก่อน แล้วค่อยสลับ
git archive --format=tar <commit> 01-WEBSITE \
  | ssh <server> 'set -e; cd /opt/biotensor; T=$(mktemp -d); tar -xf - -C "$T"; rm -rf 01-WEBSITE; mv "$T/01-WEBSITE" .; rmdir "$T"; echo <commit> > DEPLOYED_COMMIT'

# 3) build และสลับเฉพาะ website (gateway / license-server / license-db ไม่ถูกสร้างใหม่)
cd /opt/biotensor
$DC build website && $DC up -d --no-deps website

# 4) ตรวจหลัง deploy — ต้องได้ตามนี้ทุกข้อ ไม่ได้ = rollback
curl -sI https://www.biotensor.tech/ | head -1                         # HTTP/2 200
curl -s https://www.biotensor.tech/api/license/healthz                  # {"status":"ok"}
curl -sI http://www.biotensor.tech/ | head -1                           # 301 → https://www.biotensor.tech/
curl -s -o /dev/null -w '%{http_code}\n' https://www.biotensor.tech/account/login/   # 200
curl -s https://www.biotensor.tech/api/license/v1/releases              # {"releases":[]}
$DC ps                                                                   # gateway / license-server / license-db ไม่ restart
```

**Rollback เว็บ:** `docker tag biotensor-website:backup-<TS> biotensor-website:latest && $DC up -d --no-deps --no-build website` แล้วคืนโฟลเดอร์ `01-WEBSITE` และ `DEPLOYED_COMMIT` จาก `/opt/biotensor-backups/opt-biotensor-<TS>.tgz` (แตกที่ที่พักแล้วคัดลอกเฉพาะสองรายการนี้ ห้ามแตกทับทั้ง `/opt/biotensor`) · rollback ของ License Server ดู [LICENSE_SERVER.md](LICENSE_SERVER.md)

canonical / sitemap ใช้ `https://www.biotensor.tech` เป็นค่าเริ่มต้น (`01-WEBSITE/astro.config.mjs`) ไม่ต้องใส่ `SITE_URL` · ถ้าต้องใช้ URL อื่นให้ส่ง `$DC build --build-arg SITE_URL=<url> website`

## HTTPS (BT-02.01.23)

เปิดแล้วบน production เมื่อ 2026-12-13 โดย BT-03 (ขั้นตอนและการต่ออายุอยู่ใน [LICENSE_SERVER.md](LICENSE_SERVER.md))

- `docker-compose.prod.yml` + `gateway/nginx.prod.conf`: 443, HTTP → HTTPS redirect ไป `https://www.biotensor.tech`, HSTS
- `ops/certbot-renew.cron`: ต้นแบบงานต่ออายุใบรับรอง (`/etc/cron.d/biotensor-certbot` บน server)
- ห้ามใช้ขั้นตอนขอใบรับรองครั้งแรกแบบเดิม (หยุด gateway แล้ว `up` ด้วยไฟล์ไม่ครบ) — จะทำให้ HTTPS และ API หาย
