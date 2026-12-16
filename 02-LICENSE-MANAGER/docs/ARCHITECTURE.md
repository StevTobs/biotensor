# BT-03 License Manager — Architecture

อ้างอิง: `00-MASTER/architecture/LICENSE_ARCHITECTURE.md`, `AUTH_ARCHITECTURE.md`, `TECH_STACK.md` (อนุมัติใน BT-01.03) · เอกสารนี้อธิบายสิ่งที่สร้างจริงและจุดที่ต่างจากเอกสารอ้างอิง

## 1. ส่วนประกอบ

```text
02-LICENSE-MANAGER/
├── server/            License Server: FastAPI + SQLAlchemy 2 + Alembic (PostgreSQL 16; SQLite สำหรับ local/test)
│   └── src/bt_license_server/
│       ├── api/               HTTP routes (บาง): public / desktop / admin
│       ├── services/          business logic: accounts, licensing, admin, downloads
│       ├── catalog/           entitlements.v1.json (Product / Edition / Feature, มีเวอร์ชัน)
│       ├── migrations/        Alembic 0001 (schema), 0002 (TOTP replay guard) … 0007 (Education edition), 0008 (customer notes / version), 0009 (releases), 0010 (support tickets), 0011 (telemetry)
│       ├── policy.py          ค่านโยบาย (ค่าที่รอตัดสินใจมีป้าย D-xx)
│       ├── signing.py keys.py Ed25519, canonical JSON, key rotation + endorsement
│       └── cli.py             bt-license-admin (migrate, keys, create-staff, purge, seed-demo)
├── client-sdk/        bt_license_client: SDK สำหรับ Vision Forge / Vision Runtime (BT-04/05)
├── test-client/       bt-license-test-client: จำลอง Forge / Runtime (ทดสอบเท่านั้น)
├── admin-dashboard/   HTML/JS ล้วน ใช้ Design System กลาง (07-SHARED)
├── deployment/        Dockerfile, docker-compose (local/staging), backup / restore
├── tests/             server / sdk / e2e (pytest)
└── docs/
```

**Single codebase, entitlement-controlled:** ไม่มีโปรแกรมแยกตาม Edition — Edition เป็นแค่ชุดค่า entitlement ใน catalog และแอปตรวจผ่าน `status.has(key)` / `status.limit(key)` เท่านั้น

## 2. Data model (PostgreSQL)

ตารางหลัก: `organizations`, `users`, `memberships`, `staff_roles`, `licenses`, `devices`, `activations`, `leases`, `signing_keys`, `audit_log` · ตารางช่วย: `auth_sessions`, `one_time_tokens`, `idempotency_records`, `used_nonces`, `rate_limit_buckets`, `email_outbox`, `download_tokens`, `downloads`

กฎที่ฐานข้อมูลบังคับเอง (ไม่พึ่งโค้ดอย่างเดียว):
- 1 seat มีเครื่อง active ได้ 1 เครื่อง และ 1 เครื่องใช้ได้ 1 seat ต่อ License — partial unique index `ux_one_active_device_per_seat`, `ux_one_active_seat_per_device`
- Trial ได้ 1 ครั้งต่อองค์กร — `ux_one_trial_per_org`; Trial ต้องเป็น Lite 1 seat; Lifetime ไม่มีวันหมดอายุ (CHECK)
- Signing key active ได้ทีละ 1 ดอก
- `audit_log` แก้ไข / ลบไม่ได้ (trigger บน PostgreSQL)
- `organizations.version` ≥ 1 ใช้กันการแก้ทับกันในหน้า Customer Management (migration 0008, BT-06.01.01)
- ตาราง `releases` (migration 0009, BT-06.01.07–08) เก็บเวอร์ชันโปรแกรม + SHA-256 ของตัวติดตั้ง ใช้ทั้งหน้าดาวน์โหลดและ update manifest ที่ลงลายเซ็น

**ต่างจาก reference schema (`00-MASTER/architecture/sql/license_server.postgres.sql`):** เพิ่ม `devices.components` (hash รายชิ้นส่วน), `users.mfa_last_step`, ตารางช่วยด้านความปลอดภัย; token เป็น opaque เก็บ SHA-256 แทน JWT (เพิกถอนได้ทันที); สถานะ `expired` / `not_started` คำนวณจากเวลา ไม่ต้องมี cron job

## 3. Licence lifecycle

```text
Trial:  สร้าง (not_started) ─Activate ครั้งแรก→ active (7 วัน; bt_admin ตั้งระยะได้) ─ครบ→ expired
Paid:   ออกโดย bt_sales/bt_admin → active ─ต่ออายุ→ active │ suspended ⇄ active │ revoked (ถาวร)
Seat:   activate → active ─deactivate (ย้ายเครื่อง, จำกัด/ปี) / reset (Support) / revoke→ ended
```

ป้องกันการ Activate ซ้อน: lock แถว License (`SELECT … FOR UPDATE` บน PostgreSQL, `BEGIN IMMEDIATE` บน SQLite) + unique index เป็นด่านสุดท้าย + `Idempotency-Key` ทำให้การส่งซ้ำได้ผลเดิม (ทดสอบ 8 เครื่องพร้อมกันบน PostgreSQL: ได้ 1 seat)

## 4. Signed Offline Lease

- Server ลงลายเซ็น **Ed25519** (`cryptography`) บน canonical JSON (เรียง key, ไม่มีช่องว่าง, ห้าม float — ตาม RFC 8785 สำหรับข้อมูลชุดนี้) · schema: `07-SHARED/api-contracts/license-lease.schema.json`
- `refresh_after = issued + 30 วัน` · `expires_at = refresh_after + 14 วัน (D-04)` · ทั้งคู่ไม่เกินวันหมดอายุ License
- Lease ผูกกับ **device public key** — การ Refresh ต้องลงชื่อด้วย device private key (`X-BT-Device-Signature` บน method, path, timestamp ±5 นาที, nonce ใช้ครั้งเดียว, sha256 ของ body)
- Private signing key อยู่ฝั่ง Server เท่านั้น (`/keys`, 0600) — แอปฝังเฉพาะ public key

**Key rotation:** `bt-license-admin keys rotate` สร้าง key ใหม่ที่ถูก "รับรอง" (endorse) ด้วย key เก่า; key เก่าเปลี่ยนเป็น `retiring` (ยังตรวจ lease เดิมได้) · SDK เชื่อ key ใหม่เฉพาะเมื่อ chain การรับรองย้อนไปถึง key ที่ฝังในแอป → แก้ไฟล์ในเครื่องหรือ server ปลอมก็เพิ่ม key เองไม่ได้

## 5. สถานะฝั่ง Client (SDK)

| State | เมื่อไร | ใช้ฟีเจอร์ได้ |
|---|---|---|
| `active` | ก่อน `refresh_after` | ได้ |
| `grace` | ถึงรอบตรวจแต่ยังไม่ถึง `expires_at` (ออฟไลน์ / server ล่ม) | ได้ |
| `expired` | lease หรือ License หมด → `read_only` (D-03) | ไม่ได้ (เปิด Project เดิมได้) |
| `revoked` | Server ตอบว่าระงับ / เพิกถอน / seat ถูกเอาออก | ไม่ได้ |
| `invalid` | ลายเซ็นผิด, key ไม่รู้จัก, lease ของเครื่องอื่น, ไฟล์เสีย | ไม่ได้ |
| `clock_suspect` | นาฬิกาเครื่องถอยหลังเกิน 24 ชม. จากเวลาที่เคยเห็น (high-water mark รีเซ็ตด้วยเวลาของ Server) | ไม่ได้ จนกว่าแก้นาฬิกา |
| `device_changed` | fingerprint เปลี่ยน → ต้องออนไลน์ให้ Server ยืนยัน (ยอมเปลี่ยนได้ ≥ 2/4 ชิ้นส่วนตรงกัน) | ไม่ได้ จน refresh สำเร็จ |

Runtime Free ไม่ใช้ lease เลย (`RUNTIME_FREE_ENTITLEMENTS`) จึงไม่ขึ้นกับการหมดอายุของ Forge

## 6. ข้อจำกัดที่ต้องรู้ (ไม่ใช่ bug)

1. **การเพิกถอนไม่มีผลทันทีกับเครื่องออฟไลน์** — เครื่องจะรู้เมื่อ refresh ครั้งถัดไป หรือช้าที่สุดเมื่อ lease หมด (≤ 44 วันตามค่าปัจจุบัน)
2. **ป้องกันการแก้โปรแกรมฝั่ง Client ไม่ได้ 100%** — ลายเซ็นป้องกัน "ข้อมูล" สิทธิ์ ไม่ใช่ "โค้ด" ที่อ่านสิทธิ์; ผู้ที่แก้ binary ข้ามการตรวจได้ ลดความเสี่ยงด้วย code signing / obfuscation ใน BT-04 และตรวจสิทธิ์ฝั่ง server สำหรับบริการออนไลน์
3. DPAPI ป้องกันการคัดลอก device key ไปบัญชี / เครื่องอื่น แต่ผู้ใช้เจ้าของบัญชี Windows เองอ่านได้
4. Hardware fingerprint เป็นสัญญาณช่วย ไม่ใช่หลักฐาน — ตัวตนเครื่องหลักคือ device key
5. Rate limit เป็น fixed window ในฐานข้อมูล (ทำงานข้ามหลาย process) — ป้องกัน brute force ได้ แต่ไม่ใช่ DDoS protection (ต้องใช้ที่ gateway, BT-10)
