# 08-INFRASTRUCTURE (BT-10 · P1)

| ไฟล์ | หน้าที่ |
|---|---|
| `docker-compose.yml` | `gateway` (nginx :80) → `website` |
| `gateway/nginx.conf` | reverse proxy — เพิ่ม location เมื่อมีระบบใหม่ |

รันจากราก workspace:

```bash
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build -d
```

**ยังไม่มี:** HTTPS / Domain, Monitoring, Backup — ค่าเซิร์ฟเวอร์และรหัสผ่านเก็บนอก Git
