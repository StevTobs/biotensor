# 08-INFRASTRUCTURE (BT-10 · P1)

| ไฟล์                 | หน้าที่                                        |
| -------------------- | ---------------------------------------------- |
| `docker-compose.yml` | `gateway` (nginx :80) → `website`              |
| `gateway/nginx.conf` | reverse proxy — เพิ่ม location เมื่อมีระบบใหม่ |

รันจากราก workspace:

```bash
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build -d
```

**ยังไม่มี:** HTTPS / Domain, Monitoring, Backup — ค่าเซิร์ฟเวอร์และรหัสผ่านเก็บนอก Git

## Deploy ขึ้น production server (BT-02.01.22)

Server อยู่ที่ `/opt/biotensor` (Ubuntu + Docker Compose, project name `biotensor`) เข้าด้วย SSH key เท่านั้น ค่าเซิร์ฟเวอร์และรหัสผ่านไม่เก็บใน Git

ค่าลับของ License Server อยู่ที่ `/opt/biotensor-secrets/` (นอก `/opt/biotensor` การ deploy จึงไม่ลบ) **ห้ามลบ ห้ามคัดลอกเข้า Git** รายละเอียด License Server อยู่ใน [LICENSE_SERVER.md](LICENSE_SERVER.md)

### ชุดไฟล์ compose ที่ต้องใช้

| สถานะ server | `DC` |
|---|---|
| ปัจจุบัน: HTTP อย่างเดียว ยังไม่มี License Server | `docker compose -f 08-INFRASTRUCTURE/docker-compose.yml` |
| หลังเปิด HTTPS + ติดตั้ง License Server (ตั้งแต่นั้นเป็นต้นไป **ทุกครั้ง**) | `docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml` |

> เมื่อติดตั้ง License Server แล้ว ถ้า `up` ไม่ครบ 3 ไฟล์ gateway จะถูกสร้างใหม่โดยไม่มี `/api/license/` (สมัคร / เข้าสู่ระบบ / ดาวน์โหลดใช้ไม่ได้) จนกว่าจะรันใหม่ครบ 3 ไฟล์ — ใช้ `docker-compose.prod.yml` ก่อนมีใบรับรองไม่ได้ (gateway หาไฟล์ cert ไม่เจอ)

```bash
# ตั้ง DC ตามตารางด้านบน (บน server) — เลือกบรรทัดเดียว
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml"    # ตอนนี้ (HTTP, ยังไม่มี License Server)
# DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"   # หลังติดตั้ง License Server

# 1) สำรอง (ทุกครั้งก่อน deploy) — หลังมี License Server ให้สำรองฐานข้อมูลตาม LICENSE_SERVER.md ด้วย
TS=$(date -u +%Y%m%dT%H%M%SZ)
ssh <server> "tar -czf /opt/biotensor-backups/opt-biotensor-$TS.tgz -C /opt biotensor && docker tag biotensor-website:latest biotensor-website:backup-$TS"

# 2) ส่งโค้ดจาก commit ที่ทดสอบแล้ว — ต้องมี 02-LICENSE-MANAGER และ 07-SHARED เสมอ
#    เพราะคำสั่งนี้ลบโฟลเดอร์เดิมก่อนแตกไฟล์ (ไม่ส่ง = ไฟล์ License Server หายจาก server)
git archive --format=tar <commit> 01-WEBSITE 02-LICENSE-MANAGER 07-SHARED 08-INFRASTRUCTURE \
  | ssh <server> 'cd /opt/biotensor && rm -rf 01-WEBSITE 02-LICENSE-MANAGER 07-SHARED 08-INFRASTRUCTURE && tar -xf - && echo <commit> > DEPLOYED_COMMIT'

# 3) build แล้วสลับเวอร์ชัน (บน server, ใช้ DC ชุดเดียวกันทั้ง build และ up)
cd /opt/biotensor
$DC build website        # หลังเปิด HTTPS: SITE_URL=https://www.biotensor.tech $DC build website
$DC up -d
$DC exec gateway nginx -t
docker ps
```

**Rollback:** `tar -xzf /opt/biotensor-backups/<ไฟล์>.tgz -C /opt` แล้ว `$DC up -d` (DC ชุดเดียวกับตอน deploy) หรือ `docker tag biotensor-website:backup-<TS> biotensor-website:latest && $DC up -d --no-build website` · rollback ของ License Server ดู [LICENSE_SERVER.md](LICENSE_SERVER.md)

`SITE_URL` เปิด canonical / sitemap — ใส่เมื่อ HTTPS ใช้งานได้แล้วเท่านั้น (ไม่ใส่ = ไม่มี canonical)

## HTTPS (BT-02.01.23) — เตรียมไว้ ยังไม่ได้ใช้งานบน server

- `docker-compose.prod.yml` + `gateway/nginx.prod.conf`: เปิด 443, HTTP → HTTPS redirect ไปที่ `https://www.biotensor.tech`, HSTS เริ่มที่ 1 วัน
- `ops/certbot-renew.cron`: ต่ออายุใบรับรองอัตโนมัติ (webroot) — คัดลอกไป `/etc/cron.d/biotensor-certbot`
- ยังไม่ได้ทดสอบ `nginx -t` กับใบรับรองจริง ตรวจแล้วว่า port 443 จากภายนอกเข้าถึง server ได้ และ `biotensor.tech` (ไม่มี www) ยังไม่มี A record

ขั้นตอนเมื่อได้รับอนุมัติ (gateway หยุดประมาณ 15 วินาทีตอนขอใบรับรองครั้งแรก):

```bash
mkdir -p /var/www/certbot
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml stop gateway
docker run --rm -p 80:80 -v /etc/letsencrypt:/etc/letsencrypt certbot/certbot certonly --standalone -d www.biotensor.tech --agree-tos --register-unsafely-without-email --non-interactive
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml up -d
cp 08-INFRASTRUCTURE/ops/certbot-renew.cron /etc/cron.d/biotensor-certbot
```

ถ้าล้มเหลว: `docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up -d` (กลับเป็น HTTP เดิม — ใช้ได้เฉพาะตอนที่ยังไม่ได้ติดตั้ง License Server)

หลังติดตั้ง License Server แล้ว ขั้นตอนข้างบนที่หยุด / เปิด gateway ต้องใช้ `$DC` ครบ 3 ไฟล์ (เช่น `$DC stop gateway`, `$DC up -d`)
