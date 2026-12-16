# System Monitoring (BT-06.01.11)

การเฝ้าระวังมี 3 ชั้น ไม่ต้องติดตั้งระบบใหม่

| ชั้น | อะไร | ตรวจอะไร | ใครเห็น |
|---|---|---|---|
| 1. Health endpoint | `GET /healthz`, `GET /readyz` (มีอยู่แล้ว) | process ตอบ / ฐานข้อมูลและกุญแจลงลายเซ็นพร้อม | load balancer, healthcheck |
| 2. External healthcheck | [08-INFRASTRUCTURE/ops/healthcheck.sh](../../08-INFRASTRUCTURE/ops/healthcheck.sh) ทุก 5 นาที | เว็บตอบ 200, `/healthz`, `/readyz`, ใบรับรอง TLS เหลือ ≥ 14 วัน, ดิสก์ < 85% | แจ้งเตือนผ่าน webhook / อีเมล เมื่อสถานะเปลี่ยนเท่านั้น |
| 3. หน้า "ระบบ" ใน Admin Dashboard | `GET /v1/admin/system` (bt_admin, bt_support) | ฐานข้อมูล (latency), migration ตรงกับโปรแกรม, กุญแจ (มีไฟล์, อายุ), SMTP, อัตรา 5xx 15 นาทีล่าสุด, เวลาตอบ p50/p95 | ทีมงาน |

แต่ละรายการในหน้า "ระบบ" แสดงเป็น ✓ ปกติ / ! ควรตรวจ / ✕ วิกฤต พร้อมข้อความภาษาไทยว่าต้องทำอะไร
ตัวเลขคำขอเก็บในหน่วยความจำของ process ที่ตอบ (เริ่มนับใหม่เมื่อรีสตาร์ต ไม่นับ `/healthz` `/readyz`) ไม่เก็บ path, IP หรือข้อมูลผู้ใช้
ประวัติยาวให้ดูจาก JSON request log (มี `request_id` ตรงกับ Audit Log)

## ติดตั้ง healthcheck (ทำบนเซิร์ฟเวอร์ ต้องให้ผู้ดูแลเซิร์ฟเวอร์ทำ)

1. คัดลอก [healthcheck.cron.example](../../08-INFRASTRUCTURE/ops/healthcheck.cron.example) ไป `/etc/cron.d/biotensor-health`
2. ใส่ `BT_ALERT_WEBHOOK` หรือ `BT_ALERT_EMAIL` ในไฟล์ cron บนเซิร์ฟเวอร์ (ห้าม commit ค่าจริง)
3. แนะนำให้รันสคริปต์เดียวกันจากเครื่องที่สองด้วย เพื่อให้รู้เมื่อเซิร์ฟเวอร์ล่มทั้งเครื่อง

ยังไม่ได้ติดตั้งบน production: ต้องให้เจ้าของโครงการเลือกช่องทางแจ้งเตือน (chat webhook หรืออีเมล) และเครื่องที่สอง

## การทดสอบ

`tests/server/test_system_status.py` (ปกติ, กุญแจเก่า / ไฟล์กุญแจหาย, migration ไม่ถึง head แล้วหน้ายังโหลดได้, สิทธิ์, คำนวณ percentile),
`tests/e2e/test_healthcheck.py` (สคริปต์จริงกับ server จริง: ปกติ → ล่ม → แจ้งครั้งเดียว → กลับมา → แจ้งกลับมาปกติ),
`tests/e2e/test_dashboard_ui.py::test_system_status_in_browser`
