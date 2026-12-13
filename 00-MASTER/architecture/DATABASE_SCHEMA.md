# Database Schema

**รหัสงาน:** BT-01.03.05 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

| ฐานข้อมูล | ที่ตั้ง | ไฟล์อ้างอิง | ทดสอบ |
|---|---|---|---|
| License Server | PostgreSQL 16 บน Cloud | [sql/license_server.postgres.sql](sql/license_server.postgres.sql) | [sql/test_license_server.postgres.sql](sql/test_license_server.postgres.sql) (รันใน CI) |
| Vision Forge Project | SQLite 1 ไฟล์ต่อ Project ในเครื่องลูกค้า | [sql/forge_project.sqlite.sql](sql/forge_project.sqlite.sql) | [sql/test_forge_project.py](sql/test_forge_project.py) |

Business Console ไม่มีฐานข้อมูลของตัวเอง ใช้ License Server API · Vision Runtime ไม่ใช้ฐานข้อมูล อ่าน Model Package และไฟล์ตั้งค่า

## 1. License Server

```text
organizations 1─* memberships *─1 users 1─* staff_roles
      │                                  │
      1                                  1─* one_time_tokens
      *
   licenses 1─* activations *─1 devices
      │              │
      │              1─* leases
 entitlement_sets (ตาม edition)      signing_keys (public เท่านั้น)
 audit_log (append-only) · idempotency_keys · downloads
```

กติกาที่บังคับในฐานข้อมูล (ไม่พึ่งโค้ดอย่างเดียว):

- **1 Active Device ต่อ Seat:** unique index บางส่วน `(license_id, seat_no) WHERE status='active'` ทำให้ Activate พร้อมกันสอง request ได้ผลเพียงหนึ่ง
- **Trial 1 ครั้งต่อองค์กร** และ Trial ต้องเป็น Lite 1 Seat
- Email ไม่สนตัวพิมพ์เล็กใหญ่ (`citext`) และไม่ซ้ำ
- Token และรหัสผ่านเก็บเป็น hash เท่านั้น · private key ไม่อยู่ในฐานข้อมูล
- `audit_log` ให้ role ของแอปมีสิทธิ์ INSERT / SELECT เท่านั้น

## 2. Vision Forge Project

```text
<Project>/
├── project.db        # SQLite (WAL)
├── images/           # ไฟล์ภาพตั้งชื่อตาม sha256 (ตรวจภาพซ้ำได้)
├── masks/
├── runs/<id>/        # checkpoint, log
└── exports/*.btpkg
```

- `dataset_version` + `dataset_item` ตรึงการแบ่ง train / val / test ด้วย `split_seed` และ `manifest_sha256` ทำให้ Training ทำซ้ำได้ (Reproducibility)
- `split_by = 'session'` แบ่งตามวิดีโอ / รอบถ่าย เพื่อป้องกัน Data Leakage ระหว่างเฟรมที่เกือบเหมือนกัน
- `training_run.config` เก็บ hyperparameter และ seed ทั้งหมด · `hardware` เก็บ GPU / driver ที่ใช้
- `job` เก็บงานเบื้องหลัง เพื่อกู้คืนหลังโปรแกรมล้ม (Crash Recovery)
- เปลี่ยน schema ผ่าน migration ที่มีเลข `meta.schema_version` เท่านั้น เปิด Project ที่สร้างจากแอปรุ่นใหม่กว่าให้แจ้งเตือนและเปิดแบบอ่านอย่างเดียว
