# Backup และการทดสอบ Restore (BT-06.01.12)

ข้อมูลที่ต้องสำรองของ License Manager มี 2 ส่วน

| ส่วน | อยู่ที่ | ความถี่ | หมายเหตุ |
|---|---|---|---|
| ฐานข้อมูล PostgreSQL (License, ลูกค้า, Audit, Ticket, เวอร์ชัน) | volume `license-db` / `pgdata` | ทุกวัน | `backup.sh` |
| กุญแจลงลายเซ็นส่วนตัว (`/keys`) | volume `keys` | หลัง `keys init` และทุกครั้งที่ `keys rotate` | `backup.sh --with-keys` · **ถ้าหาย lease ที่ออกไปแล้วจะตรวจไม่ผ่านกับกุญแจใหม่** |

## สคริปต์ (`deployment/scripts/`)

| สคริปต์ | ทำอะไร |
|---|---|
| `backup.sh [--with-keys] [--keep-days N] [OUT]` | `pg_dump` (และ tar ของ `/keys`) · ถ้าตั้ง `BT_BACKUP_GPG_RECIPIENT` จะเข้ารหัสด้วย public key แล้วลบไฟล์ที่ไม่เข้ารหัส · สร้าง `.sha256` ทุกไฟล์ และ `LAST_BACKUP` · `--keep-days` ลบ backup เก่ากว่า N วัน |
| `verify-backup.sh FILE` | ตรวจ checksum → ถอดรหัส (ถ้าเป็น .gpg) → restore ลง PostgreSQL **container ชั่วคราว** → ตรวจว่ามี `alembic_version`, มีกุญแจ active 1 ดอก และนับแถวตารางหลัก · ไม่แตะฐานข้อมูลจริง |
| `restore.sh FILE --yes` | ตรวจ checksum + ถอดรหัส แล้ว **แทนที่** ฐานข้อมูลจริงทั้งหมด (หยุด license-server ระหว่างทำ) |
| `restore-keys.sh FILE --yes` | ใส่กุญแจจาก backup กลับลง volume `keys` (ใช้ก่อนเริ่ม license-server บนเครื่องใหม่) |
| `dr-drill.sh` | ซ้อมกู้ระบบทั้งชุดบนเครื่อง local (ดู DISASTER_RECOVERY.md) |

ตัวอย่างตั้งเวลา: [deployment/backup.cron.example](../deployment/backup.cron.example)

## หลักการ

- **เข้ารหัสด้วย public key** — เซิร์ฟเวอร์มีแค่ public key ของเจ้าของ backup ถ้าเซิร์ฟเวอร์ถูกเจาะ ผู้บุกรุกอ่าน backup เก่าไม่ได้
  private key เก็บนอกเซิร์ฟเวอร์ (เช่นเครื่องเจ้าของ + สำเนาออฟไลน์) **ห้าม commit กุญแจหรือ backup ลง Git**
- **3-2-1** — อย่างน้อย 3 สำเนา, 2 สื่อ, 1 นอกสถานที่: เก็บบนเซิร์ฟเวอร์ 30 วัน + คัดลอกออกนอกเซิร์ฟเวอร์ทุกวัน
- **backup ที่ไม่เคย restore = ยังไม่มี backup** — รัน `verify-backup.sh` กับไฟล์ล่าสุดทุกสัปดาห์บนเครื่องที่มี private key และเก็บผล
- backup เป็นข้อมูลลูกค้า (อีเมล, ชื่อองค์กร) ต้องคุมสิทธิ์ (`umask 077`) และลบตามระยะเก็บ

## ผลทดสอบจริง (2026-12-15, Docker + PostgreSQL 16 ในเครื่องพัฒนา)

`tests/e2e/test_backup_scripts.py` — 3 passed:
backup แบบเข้ารหัส (กุญแจใน tar อ่านไม่ออก, ไม่มีไฟล์ plain เหลือ) · ลบไฟล์เก่ากว่า `--keep-days` · `verify-backup.sh` restore ได้และนับ
`organizations=1` · ไฟล์ถูกแก้ → checksum ไม่ผ่าน (exit 3) ทั้ง verify และ restore · `restore.sh` ไม่ยอมทำถ้าไม่มี `--yes` ·
ลบข้อมูลแล้ว restore กลับมาครบ · backup แบบไม่เข้ารหัสยังใช้ได้เหมือนเดิม · ไฟล์ที่ไม่ใช่ dump ถูกปฏิเสธ (exit 5)

## ยังไม่ได้ทำบน production (ต้องให้เจ้าของ / ผู้ดูแลเซิร์ฟเวอร์ทำ)

- สร้างคู่กุญแจ gpg ของเจ้าของ backup และ import public key บนเซิร์ฟเวอร์
- ติดตั้ง cron และเลือกที่เก็บนอกเซิร์ฟเวอร์ (offsite)
- ไฟล์กุญแจที่สำรองไว้แล้ว (`/opt/biotensor-backups/license/`) ยังไม่ได้เข้ารหัสตามบันทึกใน 08-INFRASTRUCTURE/LICENSE_SERVER.md
