# จำกัดอายุ log บน server (DECISION_REQUIRED E-6) — ติดตั้งบน production แล้ว 2026-12-15

เป้าหมาย: log ของ Docker (gateway nginx, website, license-server, license-db) และ log ระบบ เก็บไม่เกิน 1 ปี ตาม Privacy ข้อ 6
วิธีที่เลือก: ให้ Docker ส่ง log เข้า journald แล้วให้ journald ลบ log ที่อายุเกิน 365 วัน (`docker logs` ยังใช้ได้ตามเดิม)

ขั้นตอน (ต้องได้รับอนุมัติก่อน เพราะ container ทุกตัวถูกสร้างใหม่ เว็บหยุดราว 10–30 วินาที):

```sh
# 0. สำรองตาม LICENSE_SERVER.md ก่อน
install -m 644 journald-biotensor.conf /etc/systemd/journald.conf.d/biotensor-retention.conf   # mkdir -p ก่อน
systemctl restart systemd-journald
install -m 644 docker-daemon.json /etc/docker/daemon.json     # ไฟล์นี้ยังไม่มีบน server (ตรวจแล้ว 2026-12-14)
systemctl restart docker                                       # container กลับมาเองตาม restart policy
cd /opt/biotensor && $DC up -d --force-recreate                # driver ใหม่มีผลกับ container ที่สร้างใหม่เท่านั้น
# smoke test ตาม LICENSE_SERVER.md
```

Rollback: ลบ `/etc/docker/daemon.json` → `systemctl restart docker` → `$DC up -d --force-recreate`

log แบบ json-file เดิมใน `/var/lib/docker/containers` หายไปเมื่อ container ถูกสร้างใหม่ (ต้องการเก็บไว้ ให้คัดลอกก่อนขั้นตอนสุดท้าย)
