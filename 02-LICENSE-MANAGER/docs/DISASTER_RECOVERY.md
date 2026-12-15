# Disaster Recovery (BT-06.01.13)

แผนกู้ License Manager (API + ฐานข้อมูล + กุญแจลงลายเซ็น) เมื่อเกิดเหตุร้ายแรง เว็บไซต์เป็น static deploy ใหม่จาก Git ได้

## เป้าหมาย (เสนอ รอเจ้าของโครงการยืนยัน)

| | เป้าหมาย | เหตุผล |
|---|---|---|
| RPO (ข้อมูลที่ยอมเสีย) | ≤ 24 ชั่วโมง | backup รายวัน · lease ที่ลูกค้ามีอยู่ใช้ offline ต่อได้ตามระยะ grace จึงไม่ทำให้โปรแกรมลูกค้าหยุด |
| RTO (เวลากลับมาให้บริการ) | ≤ 4 ชั่วโมง | ซ้อมจริงกู้ stack จาก backup ได้ใน 22 วินาที (ไม่รวมเตรียมเครื่อง/DNS) เวลาที่เหลือเผื่อหาเครื่องใหม่และ DNS |

ระหว่างระบบล่ม: Vision Forge / Runtime ที่ activate แล้วยังทำงานด้วย lease เดิมจนหมดระยะ offline grace
สิ่งที่ทำไม่ได้: สมัคร, activate เครื่องใหม่, ดาวน์โหลด, ตรวจอัปเดต, Support Ticket

## สถานการณ์และขั้นตอน

ตัวแปร: `C="docker compose -f 08-INFRASTRUCTURE/docker-compose.yml -f 08-INFRASTRUCTURE/docker-compose.prod.yml -f 08-INFRASTRUCTURE/docker-compose.license.yml"`
และ `export BT_LICENSE_COMPOSE="$C" BT_LICENSE_DB_SERVICE=license-db`

| # | เหตุการณ์ | รู้ได้จาก | ทำอะไร |
|---|---|---|---|
| 1 | process ล่ม / ค้าง | healthcheck: `/healthz` ไม่ตอบ | `$C restart license-server` · ดู `$C logs --tail 200 license-server` |
| 2 | ฐานข้อมูลเสีย / ข้อมูลถูกลบผิด | `/readyz` 503, หน้า "ระบบ" ✕ ฐานข้อมูล | หยุดรับคำขอ → `verify-backup.sh <ล่าสุด>` บนเครื่องที่มี private key → `restore.sh <ล่าสุด> --yes` → `/readyz` · แจ้งลูกค้าว่าข้อมูลหลังเวลา backup หาย (เช่นบัญชีที่สมัครใหม่) |
| 3 | เซิร์ฟเวอร์หายทั้งเครื่อง | healthcheck จากเครื่องที่สอง | เครื่องใหม่ → ติดตั้งตาม 08-INFRASTRUCTURE/README.md → `$C up -d license-db` → `restore-keys.sh <keys backup> --yes` → `restore.sh <db backup> --yes` → `$C up -d` → ชี้ DNS → ต่อใบรับรอง TLS → smoke test (LICENSE_SERVER.md) |
| 4 | ไฟล์กุญแจส่วนตัวหาย (ข้อมูลยังอยู่) | หน้า "ระบบ" ✕ กุญแจ, `/readyz` 503 | `restore-keys.sh <keys backup> --yes` แล้ว restart · ถ้าไม่มี backup กุญแจ: `keys init` ใหม่ = **ลูกค้าทุกรายต้อง refresh lease ออนไลน์** และโปรแกรมที่ pin กุญแจเดิมจะไม่เชื่อกุญแจใหม่ → ต้องออก release ใหม่ |
| 5 | กุญแจส่วนตัวรั่ว | ตรวจพบการเข้าถึงผิดปกติ | `keys rotate` ทันที แล้ว mark กุญแจเดิมเป็น `revoked` (ต้องรอ lease เก่าหมดอายุ) · ออก release ที่ไม่เชื่อกุญแจเดิม · เปลี่ยนรหัส DB / SMTP · ตรวจ Audit Log · แจ้งตามกฎหมายข้อมูลส่วนบุคคลถ้ามีข้อมูลลูกค้ารั่ว |
| 6 | release ใหม่ทำให้ระบบพัง | healthcheck / error rate | rollback ตาม LICENSE_SERVER.md (image เดิม; ถ้ามี migration ใหม่ให้ restore dump ก่อน deploy) |
| 7 | ส่งอีเมลไม่ได้ (SMTP) | หน้า "ระบบ" / ลูกค้าแจ้ง | การสมัครตอบ 503 ให้ลองใหม่ได้ · คำตอบ Ticket ยังบันทึก · เปลี่ยนผู้ให้บริการด้วย `license-ops/set-smtp.sh` |

หลังกู้ทุกครั้ง: ตรวจหน้า "ระบบ" ใน Admin Dashboard ว่า ✓ ทุกข้อ · เทียบ `GET /v1/keys` กับค่าที่บันทึกใน LICENSE_SERVER.md ·
บันทึกเหตุการณ์ (เวลาเกิด, เวลารู้, เวลากู้เสร็จ, ข้อมูลที่หาย, สาเหตุ, สิ่งที่จะแก้) ในเอกสารภายใน

## การซ้อม (drill)

`sh 02-LICENSE-MANAGER/deployment/scripts/dr-drill.sh` บนเครื่อง local / staging เท่านั้น: สร้าง stack แยก (`bt-dr-drill`, port 18181),
สร้างบัญชีตัวอย่าง, backup ฐานข้อมูล + กุญแจ, **ลบทุก container และ volume**, กู้จาก backup อย่างเดียว แล้วตรวจว่ากุญแจ (`/v1/keys`)
และข้อมูลเหมือนเดิม พร้อมจับเวลา

**ผลซ้อมจริง 2026-12-15 (เครื่องพัฒนา, Docker Desktop):**

```text
== 1. build and start bt-dr-drill on http://127.0.0.1:18181
   users=1 organizations=1 keys={"keys":[{"key_id":"lease-20261215-13e2ad", ... "status":"active" ...}]}
== 2. backup (database + keys)
== 3. disaster: remove all containers and volumes
== 4. recover from the backup only
== 5. check
OK drill passed: same signing key, users=1 organizations=1, recovery took 22s (RTO, excluding image build)
```

แนะนำ: ซ้อมทุกไตรมาส และทุกครั้งที่เปลี่ยนโครงสร้าง deploy · ซ้อมสถานการณ์ #3 บนเครื่องจริงอย่างน้อยปีละครั้ง (ยังไม่ได้ทำ)

## เรื่องที่ต้องให้เจ้าของโครงการตัดสินใจ

- ยืนยัน RPO / RTO และผู้รับผิดชอบเวร (on-call) · ช่องทางแจ้งลูกค้าเมื่อระบบล่ม
- ที่เก็บ backup นอกเซิร์ฟเวอร์ และผู้ถือ private key ของ backup (อย่างน้อย 2 คน)
- ซ้อมกู้บนเครื่องจริง (สถานการณ์ #3) — ต้องมีเครื่องสำรองและสิทธิ์ DNS
