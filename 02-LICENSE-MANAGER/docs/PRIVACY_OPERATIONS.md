# ปิดบัญชี ระยะเวลาเก็บข้อมูล และคำขอตาม PDPA — คู่มือเจ้าหน้าที่

ใช้กับข้อความ Legal ฉบับ `2026-12-13-review-2` บนเว็บ (Privacy ข้อ 6–7, Terms ข้อ 8) ระยะเวลาทุกค่าในเอกสารนี้ยังเป็น **ค่าเสนอ รอเจ้าของและผู้ตรวจทางกฎหมายยืนยัน** (ดู DECISION_REQUIRED.md ส่วน E) ระบบยังไม่ได้ผ่านการตรวจ PDPA อย่างเป็นทางการ

คำสั่งทั้งหมดรันบน server ผ่าน compose 3 ไฟล์ (ดู `08-INFRASTRUCTURE/LICENSE_SERVER.md`):

```sh
cd /opt/biotensor
DC="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"
$DC exec license-server bt-license-admin <คำสั่ง>
```

## 1. ปิดบัญชี (Terms ข้อ 8)

1. **ยืนยันตัวตน:** รับเฉพาะคำขอที่ส่งจาก**ที่อยู่อีเมลของบัญชีนั้นเอง** ถ้าส่งจากที่อยู่อื่น ให้ตอบกลับว่าต้องส่งจากอีเมลของบัญชี (อย่ายืนยันว่าอีเมลนั้นมีบัญชีหรือไม่) บันทึกวันที่ได้รับคำขอ
2. **ทดลองก่อน (ไม่เปลี่ยนอะไร):**
   ```sh
   $DC exec license-server bt-license-admin close-account --email <อีเมล> --reason "คำขอทางอีเมล <วันที่>" --staff <ชื่อเจ้าหน้าที่> --dry-run
   ```
3. **ถ้าคำสั่งตอบ `refused` (exit code 2):** บัญชีเป็นเจ้าขององค์กรที่มีสมาชิกคนอื่น หรือมี License แบบชำระเงิน ระบบหยุดและไม่เปลี่ยนอะไร ให้จัดการด้วยมือก่อน
   - มีสมาชิกคนอื่น → ติดต่อผู้ใช้ให้โอนสิทธิ์เจ้าขององค์กร หรือแจ้งสมาชิก
   - มี License ชำระเงิน → ทำตามสัญญา License (ฝ่ายขาย) หลักฐานการขายต้องเก็บตามกฎหมายบัญชี/ภาษี
4. **ปิดจริง:** รันคำสั่งเดิมโดยไม่มี `--dry-run` ระบบจะ
   - เพิกถอน session ทุกตัว (เว็บและแอป) — เข้าสู่ระบบไม่ได้อีก
   - ยกเลิกลิงก์ในอีเมลและลิงก์ดาวน์โหลดที่ยังไม่ได้ใช้
   - สิ้นสุดสิทธิ์ทดลอง (trial) ขององค์กรที่ผู้ใช้เป็นเจ้าของ และ activation ที่ยังเปิดอยู่
   - ยกเลิกการรับข่าวสาร บันทึก audit `account.close` และแสดงวันที่จะลบ (`anonymise_after` = ปิด + 90 วัน)
   - รันซ้ำได้ ครั้งที่สองตอบ `already_closed: true` และไม่เปลี่ยนอะไร
5. **ตอบกลับผู้ใช้ภายใน 30 วันนับจากวันที่ได้รับคำขอ:** แจ้งว่าปิดแล้ว และข้อมูลจะถูกลบหรือทำให้ระบุตัวตนไม่ได้ภายใน 90 วัน ยกเว้นหลักฐานที่กฎหมายกำหนด

บัญชีเจ้าหน้าที่ปิดด้วยคำสั่งนี้ไม่ได้ ต้องถอดสิทธิ์เจ้าหน้าที่ก่อน

## 2. ลบตามระยะเวลา (Privacy ข้อ 6)

```sh
$DC exec license-server bt-license-admin retention --dry-run   # บอกจำนวนที่จะลบ ไม่ลบจริง
$DC exec license-server bt-license-admin retention             # ลบจริง + purge เดิม (nonce, rate limit, idempotency)
```

| ข้อมูล | เมื่อไร | ทำอะไร |
|---|---|---|
| บัญชีที่ปิดแล้ว | ปิดครบ 90 วัน | อีเมลเปลี่ยนเป็น `deleted-<id>@deleted.invalid`, ชื่อ "Deleted user", ลบรหัสผ่าน/MFA, ลบ session ลิงก์ ประวัติดาวน์โหลด สมาชิกภาพ |
| องค์กรที่ผู้ใช้เป็นเจ้าของ (ไม่มีสมาชิกอื่น) | พร้อมบัญชี | ลบ trial, activation, lease ของ trial และองค์กร |
| License แบบชำระเงิน (annual / lifetime หรือมี `order_reference`) | **ไม่ลบ** | เก็บ License และองค์กรไว้เป็นหลักฐานบัญชี/ภาษี activation ยังอยู่แต่ตัดการเชื่อมกับตัวบุคคล (`user_id` = ว่าง) |
| อุปกรณ์ | พร้อมบัญชี | ลบถ้าไม่มี activation อื่นอ้างถึง ถ้ายังมี ล้างชื่อเครื่องและรายละเอียดฮาร์ดแวร์ |
| บันทึกความปลอดภัย (audit log มี IP) | อายุเกิน 365 วัน | ลบ |
| session / ลิงก์ที่หมดอายุแล้ว | หมดอายุเกิน 30 วัน | ลบ |

ไม่แตะ: signing key (`license-keys` volume), ตาราง `signing_keys`, License ชำระเงิน, ไฟล์ backup

**การป้องกันใน PostgreSQL (migration 0004):** ตาราง `audit_log` ยังแก้ไขหรือ TRUNCATE ไม่ได้ การลบทำได้เฉพาะเมื่อ transaction เปิดสวิตช์ `bt.audit_retention` **และ** แถวนั้นอายุเกิน 365 วันตามนาฬิกาของฐานข้อมูล ถ้าโค้ดผิดพลาดก็ลบบันทึกที่ใหม่กว่านั้นไม่ได้

**cron** (ติดตั้งบน production แล้ว 2026-12-15 ดูผลใน `/var/log/biotensor-license-retention.log` และ `/var/log/biotensor-backup-prune.log`): `deployment/privacy-retention.cron.example` (ลบตามระยะเวลา) · `deployment/backup-prune.cron.example` (backup อายุเกิน 30 วัน) · `deployment/log-retention/` (log ไม่เกิน 1 ปี)

## 3. log ของ server (Docker / nginx) — ติดตั้งข้อ 1 (journald) แล้ว 2026-12-15

log ของ gateway (nginx), website และ license-server ออกทาง stdout ของ Docker (json-file driver ค่าเริ่มต้นของ Docker **ไม่จำกัดอายุและขนาด**) ข้อเสนอ เรียงจากที่แนะนำ:

1. **journald driver** — เก็บ log ของทุก container ใน systemd-journald แล้วจำกัดอายุที่เดียว
   ```ini
   # /etc/docker/daemon.json
   { "log-driver": "journald" }
   # /etc/systemd/journald.conf.d/biotensor.conf
   [Journal]
   MaxRetentionSec=365day
   SystemMaxUse=2G
   ```
   มีผลกับ container ที่สร้างใหม่ ต้อง `up -d --force-recreate` (gateway หยุดไม่กี่วินาที → ต้องขออนุมัติ) ดู log ด้วย `journalctl CONTAINER_NAME=biotensor-gateway-1`
2. **json-file + จำกัดขนาด** — ใส่ใน compose: `logging: { driver: json-file, options: { max-size: "20m", max-file: "10" } }` จำกัดขนาด ไม่ได้จำกัดอายุ แต่ระบบที่มีคนใช้น้อยจะเก็บย้อนหลังน้อยกว่า 1 ปีแน่นอน ทางนี้ง่ายกว่าแต่ยืนยันเรื่อง "ไม่เกิน 1 ปี" ไม่ได้ตรง ๆ

ทั้งสองทางต้องแก้ `08-INFRASTRUCTURE/` (นอกขอบเขตงานนี้) และ recreate container ส่วน `/var/log/auth.log` ของ SSH ใช้ logrotate ของ Ubuntu อยู่แล้ว (ค่าเริ่มต้นราว 4 สัปดาห์)

## 4. คำขอสำเนาข้อมูล (Privacy ข้อ 7)

1. ยืนยันตัวตนแบบเดียวกับข้อ 1 (ส่งจากอีเมลของบัญชี)
2. ส่งออก:
   ```sh
   $DC exec license-server bt-license-admin export-user --email <อีเมล> > /root/export-<วันที่>.json
   chmod 600 /root/export-<วันที่>.json
   ```
   (หรือ `--output <path>` ภายใน container — ไม่เขียนทับไฟล์ที่มีอยู่ และตั้งสิทธิ์ 600)
3. ไฟล์ JSON มี: บัญชี องค์กรและบทบาท License ขององค์กร activation อุปกรณ์ ประวัติการตรวจสิทธิ์ (lease) session (เวลาเท่านั้น) ประวัติดาวน์โหลด และบันทึกความปลอดภัยที่เกี่ยวกับบัญชี (รวม IP) **ไม่มี** password hash, token, secret ของ MFA หรือกุญแจใด ๆ
4. ส่งไฟล์ไปที่อีเมลของบัญชีภายใน 30 วัน แล้วลบไฟล์บน server (`shred -u`)
5. คำขอแก้ไข: ผู้ใช้แก้ชื่อ เบอร์โทร LINE ID และการรับข่าวสารเองได้ที่หน้าบัญชี (`PATCH /v1/me`) ข้อมูลอื่นให้ bt_admin แก้ในฐานข้อมูลและจดบันทึกไว้ คำขอลบ: ใช้ขั้นตอนปิดบัญชีในข้อ 1
