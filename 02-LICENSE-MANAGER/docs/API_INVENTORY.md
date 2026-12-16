# BT-03 — API Inventory

Contract ทางการ: [`07-SHARED/api-contracts/license-api.openapi.yaml`](../../07-SHARED/api-contracts/license-api.openapi.yaml) (OpenAPI 3.1, **v0.2.0**) · รหัส error: [`error-codes.json`](../../07-SHARED/api-contracts/error-codes.json) · lease: [`license-lease.schema.json`](../../07-SHARED/api-contracts/license-lease.schema.json)

`tests/server/test_contracts.py` ตรวจว่าทุก route ที่ server เปิดจริงตรงกับ OpenAPI ทั้งสองทาง (ไม่มี route เกิน / ขาด) และ lease จริงผ่าน JSON Schema

## รูปแบบร่วม

- Base path `/v1` · JSON · error เป็น RFC 9457 `application/problem+json` มี `code` (BT-LIC-xxxx) และ `request_id`
- ทุก response มี `X-Request-ID`; body จำกัด 64 KB
- **Auth:** `Bearer` = access token ของลูกค้า (15 นาที) · `Device` = ลายเซ็น Ed25519 ของเครื่อง + timestamp ±5 นาที + nonce ใช้ครั้งเดียว · `Admin` = cookie `bt_admin` (HttpOnly, SameSite=Strict, path `/v1/admin`) + header `X-CSRF-Token` สำหรับ method ที่แก้ข้อมูล
- **Idempotency-Key** (UUID, เก็บ 24 ชม.): บังคับใน `POST /v1/activations` และ `POST /v1/admin/licenses` · ไม่บังคับใน `PATCH /v1/admin/customers/{id}` · key เดิมกับ body ต่าง → 422 BT-LIC-0422
- **Rate limit:** ต่อ IP และ/หรือ ต่อบัญชี เกินแล้ว 429 + `Retry-After`

## Endpoint

| Method | Path | Auth | Rate limit | Idempotent | หมายเหตุ |
|---|---|---|---|---|---|
| GET | `/healthz` | – | – | – | process ยังทำงาน |
| GET | `/readyz` | – | – | – | ต่อฐานข้อมูลได้ + มี signing key (ไม่ได้ → 503) |
| POST | `/v1/accounts` | – | 10/ชม./IP | – | ตอบ 202 เสมอ (ไม่บอกว่าอีเมลมีแล้วหรือไม่) |
| POST | `/v1/accounts/verify-email` | – | 30/ชม./IP | – | token ใช้ครั้งเดียว (24 ชม.) |
| POST | `/v1/accounts/password-reset` | – | 30/ชม./IP | – | ตอบ 202 เสมอ |
| POST | `/v1/accounts/password-reset/confirm` | – | 30/ชม./IP | – | token 30 นาที; เพิกถอน session เดิมทั้งหมด |
| POST | `/v1/auth/token` | – | 20/นาที/IP + 5/15 นาที/บัญชี | – | email + password → access (15 นาที) + refresh (30 วัน); ผิดซ้ำล็อก 15 นาที |
| POST | `/v1/auth/refresh` | – | 20/นาที/IP | – | หมุน refresh token; ใช้ token เก่าซ้ำ = เพิกถอนทั้งสาย |
| POST | `/v1/auth/logout` | Bearer | – | – | |
| POST | `/v1/auth/session` | – | เหมือน `/v1/auth/token` | – | เว็บเข้าสู่ระบบ: ตั้ง cookie `bt_session` (HttpOnly, Secure, SameSite=Strict, 7 วัน, idle 24 ชม.) + ตอบ `csrf_token` (BT-03.01.50) |
| GET · DELETE | `/v1/auth/session` | Cookie (DELETE + CSRF) | – | – | ดูผู้ใช้ + csrf_token หลังโหลดหน้าใหม่ / ออกจากระบบ |
| GET | `/v1/me` · `/v1/me/licenses` · `/v1/me/activations` | Bearer หรือ Cookie | – | – | เห็นเฉพาะขององค์กรตัวเอง · ทุก endpoint ที่ใช้ Bearer รับ Cookie ได้ (POST/PATCH/DELETE ต้องมี `X-CSRF-Token`) |
| POST | `/v1/trials` | Bearer | – | (ฐานข้อมูล) | 1 ครั้งต่อองค์กร (unique index); ซ้ำ → 409 BT-LIC-4403 |
| POST | `/v1/activations` | Bearer + device proof | 10/ชม./License | ✓ (บังคับ) | ตอบ signed lease; seat เต็ม → 409 BT-LIC-4409 |
| POST | `/v1/activations/{id}/lease` | Device | 30/ชม./activation | (nonce) | Refresh lease รายเดือน |
| DELETE | `/v1/activations/{id}` | Device หรือ Bearer | – | (nonce เมื่อเป็น Device) | ย้ายเครื่อง (จำกัดครั้ง/ปี, D-05) |
| GET | `/v1/keys` | – | – | – | public keys + endorsement (สำหรับ rotation) |
| GET | `/v1/catalog` | – | – | – | Product / Edition / Feature ที่ใช้งาน |
| GET | `/v1/releases` | – | – | – | ตัวติดตั้งที่เผยแพร่แล้ว (ตอนนี้ว่าง) จาก `catalog/releases.v1.json` (BT-03.01.51) |
| GET | `/v1/updates/{product}` | – | 600/ชม./IP | – | `current`, `channel`, `platform` → manifest ลงลายเซ็น Ed25519 (BT-06.01.08) · ไม่มีกุญแจ → 503 BT-LIC-5510 |
| POST | `/v1/telemetry` | – | 120/ชม./IP | – | Telemetry แบบยินยอม: เหตุการณ์และค่าที่กำหนดไว้เท่านั้น ([telemetry-batch.schema.json](../../07-SHARED/api-contracts/telemetry-batch.schema.json)) → 202 (BT-06.01.14) |
| POST | `/v1/support/tickets` | Bearer หรือ Cookie | 20/ชม./บัญชี (รวมการตอบ) | ไม่บังคับ | ต้องยืนยันอีเมล · ข้อความเท่านั้น ไม่มีไฟล์แนบ (BT-06.01.09) |
| GET | `/v1/support/tickets` | Bearer หรือ Cookie | – | – | เฉพาะ Ticket ที่ตัวเองเปิด |
| GET | `/v1/support/tickets/{id}` | Bearer หรือ Cookie | – | – | ไม่มีบันทึกภายในและชื่อเจ้าหน้าที่ · ของคนอื่น → 404 |
| POST | `/v1/support/tickets/{id}/messages` | Bearer หรือ Cookie | 20/ชม./บัญชี | ไม่บังคับ | เปิด Ticket ใหม่อีกครั้ง · ปิดแล้ว → 409 |
| POST | `/v1/downloads` | Bearer หรือ Cookie | 20/ชม./บัญชี | – | ต้องยืนยันอีเมล + รุ่นต้องอยู่ใน `/v1/releases` (ไม่มี → 404 BT-LIC-4404) → token 10 นาที |
| GET | `/v1/downloads/{token}` | (token) | – | – | token ใช้ครั้งเดียว (`UPDATE … WHERE used_at IS NULL`) |
| POST · DELETE | `/v1/admin/session` | – / Admin | 10/15 นาที/IP + 5/15 นาที/บัญชี | – | password + TOTP (ใช้รหัสเดิมซ้ำไม่ได้); session 8 ชม., idle 1 ชม. |
| GET | `/v1/admin/me` · `/stats` · `/products` | Admin (ทุก role) | – | – | `/me` คืน `permissions` |
| GET | `/v1/admin/customers` | Admin (ทุก role) | – | – | ค้นหา (ชื่อ / อีเมล / เบอร์) + กรอง `has_license`, `verified`, `created_from`, `created_to` (UTC) + `sort` · แบ่งหน้า (BT-06.01.01) |
| GET · PATCH | `/v1/admin/customers/{organization_id}` | Admin; PATCH = bt_admin, bt_sales | – | ✓ (PATCH, ไม่บังคับ) | รายละเอียด + สรุป License / Activation / ดาวน์โหลด · แก้ชื่อองค์กรและบันทึกภายใน ต้องส่ง `version` (เก่า → 409) · [CUSTOMER_MANAGEMENT.md](CUSTOMER_MANAGEMENT.md) |
| GET · POST | `/v1/admin/licenses` | Admin; POST = bt_admin, bt_sales | – | ✓ (POST, บังคับ) | ค้นหา / กรอง (รวม `organization_id`, `expiring_within_days`) / แบ่งหน้า |
| GET · PATCH | `/v1/admin/licenses/{id}` | Admin; PATCH = bt_admin, bt_sales | – | – | ต่ออายุ / ระงับ / เพิกถอน / seat / custom entitlement (ต้องมีเหตุผล) / เลขคำสั่งซื้อ · `expected_updated_at` เก่า → 409 · detail มี `history` |
| GET | `/v1/admin/activations` | Admin | – | – | ประวัติการ Activate |
| POST | `/v1/admin/activations/{id}/reset` | bt_admin, bt_support | – | – | เอาเครื่องออก (ไม่นับโควตาย้ายเครื่อง) |
| GET | `/v1/admin/audit` | bt_admin, bt_support (`audit.read`) | – | – | action (prefix, wildcard เป็นตัวอักษร), target_type, target_id, actor (อีเมล), request_id, from/to (UTC) · บัญชีปิดแล้วแสดง "(บัญชีปิดแล้ว)" |
| GET | `/v1/admin/reports/audit.csv` | bt_admin (`audit.export`) | – | – | ตัวกรองเดียวกัน · ≤ 50,000 แถว · กัน CSV injection · บันทึก audit |
| GET | `/v1/admin/system` | bt_admin, bt_support (`system.read`) | – | – | ตรวจฐานข้อมูล, migration, กุญแจ, SMTP, อัตรา error + ตัวเลขคำขอของ process (BT-06.01.11) |
| GET | `/v1/admin/telemetry` | staff ทุกบทบาท (`telemetry.read`) | – | – | สรุป Telemetry แบบรวม: เครื่องที่ใช้งานรายวัน, เหตุการณ์, การเปิดแอปตามรุ่น/OS (BT-06.01.14) |
| GET | `/v1/admin/reports/licenses.csv` | bt_admin, bt_sales | – | – | กัน CSV formula injection |
| POST | `/v1/admin/organizations` | bt_admin, bt_sales | – | ✓ (บังคับ) | สร้างองค์กรให้บัญชีที่มีอยู่แล้ว (BT-06.01.02) |
| POST · PATCH · DELETE | `/v1/admin/organizations/{id}/members[/{user_id}]` | bt_admin, bt_sales | – | – | เพิ่ม / เปลี่ยนบทบาท / นำสมาชิกออก ต้องส่ง `version` |
| POST | `/v1/admin/organizations/{id}/owner` | bt_admin | – | – | โอนความเป็นเจ้าของ (เจ้าของเดิมเป็น org_admin) |
| GET | `/v1/admin/users` · `/v1/admin/users/{id}` | Admin (ทุก role) | – | – | บัญชีลูกค้า (ไม่รวม staff) ค้นหา / กรองสถานะ / ยืนยันอีเมล (BT-06.01.03) |
| POST | `/v1/admin/users/{id}/lock` · `/unlock` · `/sessions/revoke` | bt_admin, bt_support | – | – | ล็อก (ต้องมีเหตุผล) + ออกจากระบบทุกเครื่อง / ปลดล็อก (รวมล็อกชั่วคราว) |
| POST | `/v1/admin/users/{id}/verification-email` · `/password-reset` | bt_admin, bt_support | 5/ชม./คน | – | ส่งอีเมลใหม่ เจ้าหน้าที่ไม่เห็นรหัสผ่าน |
| GET · PUT | `/v1/admin/staff` · `/v1/admin/staff/{id}/roles` | bt_admin | – | – | บัญชีเจ้าหน้าที่ + ตารางสิทธิ์ / เปลี่ยนบทบาท (`expected` เก่า → 409) — [RBAC.md](RBAC.md) (BT-06.01.04) |
| GET | `/v1/admin/reports/customers.csv` | bt_admin, bt_sales | – | – | ตัวกรองเดียวกับ `/customers` · ไม่มีบันทึกภายใน · กัน CSV formula injection · บันทึก audit |
| GET | `/v1/admin/downloads/stats` | ทุกบทบาท staff (`downloads.read`) | – | – | `from`/`to` (UTC, ≤ 366 วัน), `product`, `group`=day/week/month · ตัวเลขรวมเท่านั้น ไม่มีอีเมล/รหัสผู้ใช้ |
| GET | `/v1/admin/reports/downloads.csv` | bt_admin, bt_sales (`downloads.export`) | – | – | ตัวกรองเดียวกับ `/downloads/stats` · ตัวเลขรวม · บันทึก audit |
| GET | `/v1/admin/releases` | ทุกบทบาท staff (`releases.read`) | – | – | ตัวกรอง product, status |
| POST | `/v1/admin/releases` | bt_admin (`releases.manage`) | – | ต้องมี | สร้างร่าง · ซ้ำ product+version → 409 · audit `release.create` |
| PATCH | `/v1/admin/releases/{id}` | bt_admin | – | – | `row_version` (ค่าเก่า → 409) · หลังเผยแพร่แก้ได้เฉพาะ release_notes, min_supported_version |
| POST | `/v1/admin/releases/{id}/publish` | bt_admin | – | (ทำซ้ำได้) | ต้องมีไฟล์ + SHA-256 · audit `release.publish` |
| POST | `/v1/admin/releases/{id}/withdraw` | bt_admin | – | (ทำซ้ำได้) | ต้องระบุเหตุผล · หายจาก `/v1/releases` และ update manifest ทันที |
| GET | `/v1/admin/tickets` | ทุกบทบาท staff (`tickets.read`) | – | – | ตัวกรอง q (เลข T-, หัวข้อ, องค์กร, อีเมล · escape LIKE), status (`active`), priority, category, assignee=me/none |
| GET | `/v1/admin/tickets/{id}` | ทุกบทบาท staff | – | – | ข้อความทั้งหมดรวมบันทึกภายใน · บัญชีที่ปิดแล้วไม่แสดงอีเมล/ชื่อ |
| POST | `/v1/admin/tickets/{id}/messages` | bt_admin, bt_support (`tickets.manage`) | – | ไม่บังคับ | `internal=true` = บันทึกภายใน · ตอบลูกค้า → pending_customer + อีเมลแจ้ง (มีแต่ลิงก์) |
| PATCH | `/v1/admin/tickets/{id}` | bt_admin, bt_support | – | – | status / priority / assignee · `row_version` ค่าเก่า → 409 · audit `ticket.update` |

## Error code

31 รหัส ดูรายการเต็มที่ `error-codes.json` ตัวที่ client ต้องจัดการบ่อย (ฝั่งเว็บดู [WEBSITE_INTEGRATION.md §4](WEBSITE_INTEGRATION.md)):

| HTTP | Code | ความหมาย | Client ควรทำ |
|---|---|---|---|
| 401 | BT-LIC-1401 | ไม่ได้ login / access token หมดอายุ | refresh token แล้วลองใหม่ |
| 401 | BT-LIC-1406 / 1407 | ลายเซ็นเครื่องผิด / timestamp เกิน ±5 นาที หรือ nonce ซ้ำ | ตรวจนาฬิกาเครื่อง |
| 403 | BT-LIC-4405 | License ระงับ / เพิกถอน | state `revoked` |
| 410 | BT-LIC-4410 | License หมดอายุ | state `expired` |
| 409 | BT-LIC-4409 | seat เต็ม | แนะนำให้ย้ายเครื่อง |
| 429 | BT-LIC-4411 | ย้ายเครื่องเกินโควตา | ติดต่อ Support |
| 410 | BT-LIC-4412 | activation ถูกยกเลิกแล้ว | ต้อง Activate ใหม่ |
| 429 | BT-LIC-0429 | เกิน rate limit | รอตาม `Retry-After` |
| 503 | BT-LIC-5503 / 5510 | ฐานข้อมูลไม่พร้อม / ไม่มี signing key | ใช้ lease เดิมต่อ (grace) |
| 400 | BT-LIC-0402 / 0403 | ลิงก์ยืนยัน / รีเซ็ต หมดอายุ / ถูกใช้แล้ว | ขอลิงก์ใหม่ / แจ้งว่ายืนยันแล้ว |
| 403 | BT-LIC-1405 | ใช้ cookie แต่ไม่มี `X-CSRF-Token` ที่ถูกต้อง | `GET /v1/auth/session` แล้วลองใหม่ |
| 404 | BT-LIC-4404 | ยังไม่มีตัวติดตั้งรุ่นนั้น | แสดง "ยังไม่เปิดให้ดาวน์โหลด" |
| 503 | BT-LIC-5504 | ส่งอีเมลไม่ได้ (ไม่มีอะไรถูกบันทึก) | ลองใหม่ภายหลัง (`Retry-After: 60`) |

## คำสั่งเจ้าหน้าที่สำหรับข้อความ Legal (ไม่มี HTTP endpoint)

| คำสั่ง `bt-license-admin` | ใช้กับ | หมายเหตุ |
|---|---|---|
| `close-account --email --reason [--staff] [--dry-run]` | Terms ข้อ 8 | exit 2 + `blockers` เมื่อเป็นเจ้าขององค์กรที่มีสมาชิกอื่นหรือ License ชำระเงิน |
| `retention [--dry-run]` | Privacy ข้อ 6 | cron รายวัน (ตัวอย่าง `deployment/privacy-retention.cron.example`) |
| `export-user --email [--output]` | Privacy ข้อ 7 | JSON `bt-license-user-export/1` ไม่มี hash / token / secret |

ขั้นตอน: [PRIVACY_OPERATIONS.md](PRIVACY_OPERATIONS.md) · OpenAPI 0.3.2: `/auth/session` 401/403 อ้าง Problem schema (เอกสารอย่างเดียว)
