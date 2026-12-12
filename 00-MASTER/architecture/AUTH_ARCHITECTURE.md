# Authentication Architecture

**รหัสงาน:** BT-01.03.09 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

## 1. ผู้ใช้และช่องทาง

| ผู้ใช้ | ช่องทาง | วิธียืนยันตัวตน |
|---|---|---|
| ผู้สนใจ / ลูกค้า | Website → ลงทะเบียน, Customer Portal | Email + Password, ยืนยัน Email ก่อนดาวน์โหลด (BT-02.01.12–13) |
| ผู้ใช้ Vision Forge | แอป Desktop | Login ผ่านเบราว์เซอร์ของระบบ: OAuth 2.0 Authorization Code + PKCE กับ loopback redirect (RFC 8252) แล้ว Activate |
| ทีม BIOTENSOR (Admin / Sales / Support) | Business Console | Email + Password + **MFA (TOTP) บังคับ** |
| ระบบลูกค้า → Runtime Pro API | HTTP ในเครือข่ายลูกค้า | API key ที่สร้างในเครื่อง Runtime (ไม่ผ่าน Cloud) |
| Forge UI ↔ AI Engine | stdio ภายในเครื่อง | ไม่ต้องยืนยัน เพราะไม่มี network port และ Engine เป็น child process ของ UI |

## 2. Credential และ Token

| รายการ | รูปแบบ |
|---|---|
| Password | Argon2id (memory ≥ 64 MB) · ยาวอย่างน้อย 10 ตัว · ตรวจกับรายการรหัสผ่านที่รั่ว (k-anonymity) |
| Email verification / reset | token สุ่ม 32 byte เก็บเป็น hash · ใช้ครั้งเดียว · หมดอายุ 24 ชม. (verify) / 30 นาที (reset) |
| Web session (Portal, Console) | cookie `HttpOnly; Secure; SameSite=Lax` เก็บ session id แบบ opaque · หมดอายุไม่ใช้งาน 8 ชม. (Admin 1 ชม.) · CSRF token กับคำขอที่เปลี่ยนข้อมูล |
| Desktop access token | JWT ลงชื่อ Ed25519 อายุ 15 นาที ใช้เพื่อ Activate / Deactivate เท่านั้น |
| Desktop refresh token | opaque, rotate ทุกครั้งที่ใช้, เก็บด้วย Windows DPAPI · ตรวจจับการใช้ซ้ำแล้วเพิกถอนทั้งสาย |
| License Lease | ไม่ใช่ token สำหรับเรียก API ดู [LICENSE_ARCHITECTURE.md](LICENSE_ARCHITECTURE.md) |
| Runtime API key | สุ่ม 32 byte แสดงครั้งเดียว เก็บเป็น hash · ส่งใน header `Authorization: Bearer` |

## 3. สิทธิ์ (RBAC)

| Role | ขอบเขต | ทำได้ |
|---|---|---|
| `org_owner` | องค์กรลูกค้า | ทุกอย่างในองค์กร รวมถึงเพิ่ม / ลบผู้ใช้ |
| `org_admin` | องค์กรลูกค้า | จัดการ Seat, Reset Device ของสมาชิก, ดูการใช้งาน |
| `org_member` | ตนเอง | Activate / Deactivate เครื่องตัวเอง, ดาวน์โหลด |
| `bt_support` | ทุกองค์กร (อ่าน) | ดูสถานะ License / Device, Reset Device (บันทึก Audit) |
| `bt_sales` | ทุกองค์กร | ออก / ต่ออายุ License ตาม Order |
| `bt_admin` | ระบบ | ทุกอย่าง รวมถึงระงับ License และจัดการผู้ใช้ภายใน |

ทุกการเปลี่ยนแปลงสิทธิ์และ License ของ role `bt_*` บันทึกลง `audit_log` (ใคร, ทำอะไร, กับอะไร, เมื่อไร, จาก IP ใด)

## 4. การป้องกัน

- Rate limit: login 5 ครั้ง / 15 นาที ต่อบัญชี + 20 ครั้ง / นาที ต่อ IP · Activate 10 ครั้ง / ชม. ต่อ License
- ข้อความผิดพลาดตอน login / reset ไม่บอกว่ามีบัญชีนี้หรือไม่
- HTTPS เท่านั้น (HSTS) · CORS อนุญาตเฉพาะโดเมนของ BIOTENSOR
- ข้อมูลส่วนบุคคลเก็บเท่าที่จำเป็น (PDPA): ชื่อ, Email, องค์กร · ไม่เก็บข้อมูลบัตรชำระเงิน
