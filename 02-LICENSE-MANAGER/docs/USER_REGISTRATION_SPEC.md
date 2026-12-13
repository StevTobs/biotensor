# User Registration — BT-03.01.01

**สถานะ:** READY FOR REVIEW (ยังไม่ติ๊ก Checklist — รออนุมัติจากเจ้าของ)
**ขอบเขต:** ลงทะเบียนบัญชีเท่านั้น — Email Verification (BT-03.01.02) และ Authentication (BT-03.01.03) มีโค้ดอยู่แล้วจากงานก่อนหน้า แต่ไม่อยู่ในขอบเขตการตรวจรับนี้
**ผลทดสอบ:** [TEST_REPORT_BT-03.01.01.md](TEST_REPORT_BT-03.01.01.md)
**อ้างอิง:** `00-MASTER/architecture/AUTH_ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `API_INVENTORY.md` แถว 1, `07-SHARED/api-contracts/license-api.openapi.yaml` (0.2.1)

## 1. หลักการ

- **One Account, Multiple Products:** บัญชีเดียวใช้กับ Vision Forge Lite / Professional, Vision Runtime, Customer Portal, Download Center
- License Manager เป็นเจ้าของข้อมูลบัญชี Website และ Vision Forge เป็น Client ของ API นี้ — ห้ามสร้าง User Database แยก
- แยกตารางชัดเจน: `users` / `organizations` + `memberships` / `licenses` / `devices` + `activations` — บัญชีไม่ผูกกับ License Key หรือ Hardware Fingerprint โดยตรง
- **การลงทะเบียนไม่สร้าง License, Trial, Staff role หรือ Device** — Trial ขอแยกผ่าน `POST /v1/trials` หลังยืนยัน Email แล้วเท่านั้น
- ไม่รับข้อมูล AI ของลูกค้า (Dataset, ภาพ, วิดีโอ, Model, Project, Inference result) — Allowlist ด้านล่างไม่มีช่องให้ส่ง และ body จำกัด 64 KiB

## 2. API

`POST /v1/accounts` — ไม่ต้องยืนยันตัวตน

| Field | บังคับ | ข้อกำหนด |
|---|---|---|
| `email` | ✅ | รูปแบบ Email (email-validator), ≤ 254 ตัวอักษร |
| `password` | ✅ | 10–256 **ตัวอักษร** (นับ character ไม่ใช่ byte), รองรับ passphrase ภาษาไทย, ไม่ตัดทอน |
| `name` | ✅ | 1–120 ตัวอักษร |
| `accept_terms_version` | ✅ | 1–40 ตัวอักษร — เวอร์ชัน EULA / Privacy Policy ที่ผู้ใช้ยอมรับ |
| `organization` | — | ≤ 200 ตัวอักษร, ค่าเริ่มต้น = `name` |
| `marketing_opt_in` | — | boolean, ค่าเริ่มต้น `false` |

**Field อื่นทั้งหมดถูกปฏิเสธ (400)** — เช่น `status`, `role`, `is_admin`, `email_verified(_at)`, `license`, `entitlements`, `expires_at`, `device_limit`, `organization_id`, `password_hash`

| ผลลัพธ์ | เมื่อ |
|---|---|
| `202` body ว่าง | สำเร็จ, Email ซ้ำ, หรือสมัครพร้อมกัน — **ตอบเหมือนกันทุกกรณี** |
| `400` problem+json `BT-LIC-0400` | ข้อมูลไม่ถูกต้อง, field เกิน, JSON เสีย, body > 64 KiB — `detail` บอกชื่อ field แต่ไม่สะท้อนค่าที่ส่งมา |
| `429` `BT-LIC-0429` + `Retry-After` | เกิน 10 ครั้ง/ชม./IP หรือ 5 ครั้ง/ชม./Email |
| `500` `BT-LIC-5500` | ข้อผิดพลาดที่ไม่คาดคิด — ไม่มี stack trace, transaction ถูก rollback |
| `503` `BT-LIC-5503` + `Retry-After: 5` | ฐานข้อมูลใช้ไม่ได้ |

### ตัวอย่างสำหรับ BT-02 Website / BT-04 Vision Forge (ข้อมูลตัวอย่าง)

```http
POST /v1/accounts
Content-Type: application/json

{"email": "user@example.com", "password": "<user-supplied-password>", "name": "Example User",
 "organization": "Example Company", "accept_terms_version": "2026-12"}
```

```http
HTTP/1.1 202 Accepted
Cache-Control: no-store
```

แนวทางฝั่ง Client:
- หลัง 202 ให้แสดงข้อความเดียวเสมอ "ถ้าใช้อีเมลนี้ได้ เราได้ส่งลิงก์ยืนยันไปแล้ว" — ห้ามเดาว่าบัญชีมีอยู่หรือไม่
- 400 → แสดงข้อผิดพลาดตาม field, 429 → รอตาม `Retry-After`, 5xx → ให้ลองใหม่ (การส่งซ้ำปลอดภัย ไม่สร้างบัญชีซ้ำ)
- ห้าม log หรือเก็บ password ฝั่ง Client

## 3. Data Model (ตาราง `users` — ตาม `DATABASE_SCHEMA.md` ที่อนุมัติแล้ว ไม่มี migration ใหม่)

| คอลัมน์ | หมายเหตุ |
|---|---|
| `id` UUID PK | Email ไม่ใช่ Primary Key |
| `email` varchar(254) UNIQUE | เก็บค่าที่ normalize แล้ว (trim + lower-case) — unique constraint คือตัวกันซ้ำจริง |
| `password_hash` | Argon2id `t=3, m=64 MiB, p=2`, salt สุ่มต่อรหัส (argon2-cffi), rehash อัตโนมัติเมื่อปรับพารามิเตอร์ |
| `name`, `accepted_terms_version`, `marketing_opt_in` | |
| `status` | `active` / `locked` / `deleted` |
| `email_verified_at` | NULL = ยังไม่ยืนยัน |
| `created_at` | timestamptz UTC |
| `organizations` + `memberships(role=org_owner)` | สร้างพร้อมบัญชีใน transaction เดียว — รองรับ Enterprise / หลายสมาชิกในอนาคต |

## 4. Account Status

คำสั่งงานเสนอ `PENDING_VERIFICATION / ACTIVE / SUSPENDED / DISABLED` ส่วน Schema ที่อนุมัติแล้วใช้ `status` + `email_verified_at` จึงจับคู่ตามนี้ (ดู D-R1)

| สถานะเชิงธุรกิจ | ค่าใน DB | ผล |
|---|---|---|
| PENDING_VERIFICATION | `active` + `email_verified_at IS NULL` | Sign-in ไม่ได้ (403 `BT-LIC-1403`), ขอ Trial / Download ไม่ได้ |
| ACTIVE | `active` + `email_verified_at` มีค่า | ใช้งานได้ |
| SUSPENDED | `locked` | |
| DISABLED | `deleted` | |

สถานะบัญชีแยกจากสถานะ License — License หมดอายุไม่เปลี่ยน `users.status`

## 5. ความปลอดภัย

| ความเสี่ยง | มาตรการ |
|---|---|
| SQL Injection | SQLAlchemy bound parameters ทั้งหมด |
| Mass assignment / ตั้ง role / สถานะ / License เอง | Pydantic `extra="forbid"` + ค่า server-controlled ตั้งในโค้ดเท่านั้น |
| Account enumeration | ตอบ 202 ว่างเหมือนกันทุกกรณี; hash password ทุกเส้นทาง (เวลาตอบใกล้กัน); limit ต่อ Email นับก่อนค้นบัญชี |
| สมัครซ้ำพร้อมกัน (race) | Unique constraint + จับ `IntegrityError` แล้วตอบแบบ "Email ซ้ำ" (แก้ใน BT-03.01.01 — เดิมตอบ 503) |
| Partial transaction | User + Organization + Membership + verification mail (outbox) อยู่ใน transaction เดียว |
| Oversized / malformed | body ≤ 64 KiB (ตรวจจาก Content-Length), ความยาวทุก field, JSON เสีย → 400 |
| รหัสผ่านรั่ว | ไม่ส่งกลับ, log เฉพาะ method/path/status, formatter ปิดค่าที่ชื่อ key ดูเป็นความลับ |
| Automated abuse / mail-bombing | 10/ชม./IP + 5/ชม./Email (กลไก `guards.rate_limit` เดิม, เก็บใน DB) |

## 6. Decision Log

| รหัส | การตัดสินใจ | เหตุผล | สถานะ |
|---|---|---|---|
| D-R1 | ไม่เปลี่ยน `users.status` เป็น `PENDING_VERIFICATION…` ใช้การจับคู่ใน §4 | Schema ได้รับอนุมัติแล้ว; การเปลี่ยนกระทบ Auth, Licensing, Admin Dashboard และ migration ของงานอื่น | เสนอ — รอเจ้าของยืนยัน |
| D-R2 | คง endpoint `POST /v1/accounts` (ไม่ใช้ `/api/v1/auth/register`) | ตรง API_INVENTORY + OpenAPI ที่อนุมัติ (path ทั้งหมดอยู่ใต้ `/v1/` อยู่แล้ว); ยังไม่มี Client จริงเรียกใช้ จึงเปลี่ยนได้ถ้าเจ้าของต้องการ แต่ต้องแก้ contract, server และ tests พร้อมกัน | เสนอ — รอเจ้าของยืนยัน |
| D-R3 | คง `name` และ `accept_terms_version` เป็น field บังคับ | ต้องมีหลักฐานการยอมรับ Terms ก่อนเปิดบริการ; `name` ใช้ในอีเมลและ Admin — ขัดกับ Data Minimization เล็กน้อย | เสนอ — รอเจ้าของยืนยัน |
| D-R4 | ไม่เพิ่ม first/last name, country, preferred_language | Data Minimization — ยังไม่มีข้อกำหนดใช้งาน | เสนอ |
| D-R5 | Password policy: 10–256 ตัวอักษร, ไม่บังคับชนิดอักขระ | แนว NIST SP 800-63B (ความยาวสำคัญกว่าความซับซ้อน) | เสนอ |
| D-R6 | Email normalization = trim + lower-case ทั้งที่อยู่ ไม่ตัด `+tag` หรือจุดของ Gmail | ตรงไปตรงมา คาดเดาได้ ไม่รวมบัญชีที่ผู้ใช้ตั้งใจแยก | เสนอ |
| D-R7 | เพิ่ม limit 5 ครั้ง/ชม./Email | กันการยิงอีเมลยืนยันใส่เหยื่อจากหลาย IP; ใช้กลไกเดิม | ทำแล้ว |
| D-R8 | สร้าง Organization อัตโนมัติ (`org_owner`) | ตาม schema เดิม — เตรียมรองรับ Enterprise โดยไม่ทำ Organization Management | คงเดิม |

## 7. Dependencies ก่อนเปิด Public Registration

- Privacy Policy และ Terms of Service ฉบับอนุมัติ (ค่า `accept_terms_version` ต้องอ้างถึงฉบับจริง) — ยังไม่ได้ตรวจ PDPA / GDPR อย่างเป็นทางการ
- **BT-03.01.02 Email Verification:** SMTP จริง (staging/production ห้ามใช้ outbox), ข้อความอีเมลที่อนุมัติ, หน้า `/verify-email` บน Website
- **BT-03.01.33 Rate limiting:** ตั้ง `BT_LICENSE_TRUSTED_PROXY_COUNT` ให้ตรงกับ reverse proxy จริง ไม่เช่นนั้น limit ต่อ IP จะนับ IP ของ proxy; พิจารณา CAPTCHA / bot protection
- จำกัดขนาด body สำหรับ request แบบ chunked (ไม่มี Content-Length) ที่ reverse proxy — middleware ปัจจุบันตรวจเฉพาะ Content-Length
