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

```bash
# 1) สำรอง (ทุกครั้งก่อน deploy)
TS=$(date -u +%Y%m%dT%H%M%SZ)
ssh <server> "tar -czf /opt/biotensor-backups/opt-biotensor-$TS.tgz -C /opt biotensor && docker tag biotensor-website:latest biotensor-website:backup-$TS"

# 2) ส่งโค้ดจาก commit ที่ทดสอบแล้ว แล้ว build
git archive --format=tar <commit> 01-WEBSITE 08-INFRASTRUCTURE | ssh <server> 'cd /opt/biotensor && rm -rf 01-WEBSITE 08-INFRASTRUCTURE && tar -xf - && echo <commit> > DEPLOYED_COMMIT && docker compose -f 08-INFRASTRUCTURE/docker-compose.yml build'

# 3) สลับเวอร์ชัน แล้วตรวจ
ssh <server> 'cd /opt/biotensor && docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up -d && docker ps'
```

**Rollback:** `tar -xzf /opt/biotensor-backups/<ไฟล์>.tgz -C /opt` แล้ว `docker compose -f <compose เดิม> up -d` หรือ tag image `backup-<TS>` กลับเป็น `latest`

เมื่อมีโดเมนจริง: `SITE_URL=https://<domain> docker compose ... build` เพื่อเปิด canonical / sitemap
