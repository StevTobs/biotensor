# BT-06.01.01 — Customer Management (Admin Console)

**สถานะ:** พัฒนาแล้ว รอเจ้าของโปรเจกต์ review · **ที่อยู่:** License Manager (server + `admin-dashboard/` แท็บ "ลูกค้า") · ไม่มี service หรือฐานข้อมูลแยก

"ลูกค้า" = `Organization` พร้อมสมาชิก (`Membership`) ที่สมัครผ่านเว็บไซต์ Contract: `07-SHARED/api-contracts/license-api.openapi.yaml` 0.6.0

## สิทธิ์

| ทำอะไร | bt_admin | bt_sales | bt_support | ไม่ล็อกอิน / session หมดอายุ | บัญชีลูกค้า |
|---|---|---|---|---|---|
| ดูรายการ ค้นหา กรอง ดูรายละเอียด | ✓ | ✓ | ✓ | 401 | 401 (ใช้ cookie admin เท่านั้น) |
| แก้ชื่อองค์กร / บันทึกภายใน | ✓ | ✓ | 403 | 401 | 401 |
| ส่งออก `customers.csv` | ✓ | ✓ | 403 | 401 | 401 |

Staff ที่ถูกถอดบทบาทระหว่างใช้งานได้ 403 · หน้า Audit Log เดิมดูได้โดย bt_admin, bt_support

## API

- `GET /v1/admin/customers` — พารามิเตอร์เดิม `q`, `limit`, `offset` ทำงานเหมือนเดิม เพิ่ม `has_license` (true/false, นับ Trial ด้วย), `verified` (มีบัญชีที่เปิดอยู่และยืนยันอีเมลแล้วอย่างน้อย 1 คน), `created_from` / `created_to` (วันที่ UTC รวมวันสุดท้าย), `sort` (`-created_at` ค่าเริ่มต้น, `created_at`, `name`, `-name`) · item เพิ่ม `members[].status`, `version`, `updated_at`, `read_only`
- `GET /v1/admin/customers/{organization_id}` — ข้อมูลองค์กร บันทึกภายใน สมาชิกและบทบาท สรุป License (จำนวนตามสถานะ, วันหมดอายุถัดไป, รายการสูงสุด 50) Activation ที่ใช้งานอยู่ + ล่าสุด 10 รายการ ดาวน์โหลด 30 วัน + ล่าสุด 10 รายการ (อ่านอย่างเดียว ไปต่อที่หน้า License / อุปกรณ์เดิม)
- `PATCH /v1/admin/customers/{organization_id}` — body `{version, name?, notes?}` (ฟิลด์อื่นถูกปฏิเสธ 400)
  - `name` 1–200 ตัวอักษรหลังตัดช่องว่าง ห้ามขึ้นบรรทัดใหม่ / control character
  - `notes` ไม่เกิน 2,000 ตัวอักษร ขึ้นบรรทัดได้ `null` หรือ `""` = ลบบันทึก ลูกค้าไม่เห็นบันทึกนี้
  - `version` ไม่ตรงกับค่าปัจจุบัน → **409 BT-LIC-4429** ไม่เขียนอะไรเลย (ป้องกันการแก้ทับกัน)
  - `Idempotency-Key` (UUID, ไม่บังคับ) ส่งซ้ำด้วย key เดิมได้ผลเดิม ไม่มี audit ซ้ำ · key เดิมแต่ body ต่าง → 422 BT-LIC-0422 · ส่งค่าเดิมซ้ำโดยไม่มี key → 200 ไม่เปลี่ยน version ไม่มี audit
  - ลูกค้าที่ไม่มีบัญชีที่เปิดอยู่แล้ว (`read_only`) → 409
- `GET /v1/admin/reports/customers.csv` — ตัวกรองเดียวกับรายการ คอลัมน์ organization_id, organization, created_at, members, owner_name, owner_email, owner_phone, email_verified, licenses_total, licenses_active, next_expiry · ไม่มีบันทึกภายใน · ค่าที่ขึ้นต้นด้วย `= + - @` tab CR ถูกเติม `'` (กัน formula injection) · ทุกการส่งออกบันทึก `admin.report_export` พร้อมตัวกรอง

id ที่ไม่มีหรือไม่ใช่ UUID → 404 BT-LIC-0404 · พารามิเตอร์ผิดรูปแบบ → 400 BT-LIC-0400 (รูปแบบ RFC 9457 เดิม)

## Audit Log

ทุกการแก้ไขบันทึก `customer.update` (target `organization:<id>`) พร้อมผู้แก้ IP เวลา request_id และ:
- `changes.name` = `{before, after}`
- `changes.notes` = `{changed, before_length, after_length}` — **ไม่เก็บข้อความบันทึก** เพราะ audit log เป็น append-only และบันทึกอาจมีข้อมูลบุคคล (ดูข้อ D-1 ด้านล่าง)
- `version` = `{before, after}`

## ความเป็นส่วนตัว

- สมาชิกที่บัญชี `closed` หรือ `deleted` (anonymized) แสดงเฉพาะบทบาทและสถานะ: email, name, phone, line_id เป็น `null` ทั้งใน API, UI และ CSV และค้นหาด้วยอีเมล / เบอร์ของคนนั้นไม่เจอ
- องค์กรที่ไม่มีบัญชีที่เปิดอยู่เหลือ (เช่น หลัง anonymize แต่เก็บองค์กรไว้เพราะมี License ที่ซื้อ) เป็น `read_only` แก้ไขไม่ได้
- Response, log และ CSV ไม่มี password_hash, mfa_secret, token หรือ CSRF (มี test ตรวจ)

## UI (`admin-dashboard/`, แท็บ "ลูกค้า")

ตัวกรองครบตาม API, ปุ่มส่งออก CSV ตามตัวกรองปัจจุบัน (เห็นเฉพาะ bt_admin / bt_sales), คลิกแถวเพื่อเปิดรายละเอียด, ปุ่ม "แก้ไขข้อมูลลูกค้า" (bt_admin / bt_sales และไม่ read_only) · สถานะ: กำลังโหลด / ไม่พบข้อมูล / เชื่อมต่อไม่ได้ / เซิร์ฟเวอร์ขัดข้อง พร้อมปุ่ม "ลองอีกครั้ง" · บันทึกตอนเน็ตหลุดมีปุ่ม "ลองบันทึกอีกครั้ง" ที่ใช้ Idempotency-Key เดิม · 409 แสดงข้อความและโหลดข้อมูลล่าสุด · 401 กลับหน้าเข้าสู่ระบบ

## Migration 0008

`organizations.notes` (Text, null), `version` (Integer, ค่าเริ่ม 1, CHECK ≥ 1), `updated_at` (null) · downgrade ลบทั้งสามคอลัมน์ (บันทึกภายในหายไป)

## เรื่องที่รอเจ้าของตัดสินใจ

| # | เรื่อง | ค่าที่ใช้ตอนนี้ |
|---|---|---|
| D-1 | Audit ของบันทึกภายในควรเก็บข้อความเต็มหรือไม่ | เก็บเฉพาะว่ามีการแก้และความยาว |
| D-2 | Blueprint ยังไม่กำหนดฟิลด์ลูกค้า (เช่น เลขผู้เสียภาษี ที่อยู่ อุตสาหกรรม ผู้ดูแลฝ่ายขาย) | มีเฉพาะชื่อองค์กรและบันทึกภายใน |
| D-3 | สมาชิกที่ปิดบัญชีแล้วแต่ยังไม่ครบระยะ anonymize ควรให้ staff เห็นอีเมลหรือไม่ | ซ่อนทั้งหมด (ใช้ CLI privacy สำหรับคำขอเรื่องข้อมูล) |
| D-4 | CSV ควรมีเบอร์โทรเจ้าขององค์กรหรือไม่ | มี (เฉพาะ bt_admin / bt_sales, บันทึก audit ทุกครั้ง) |
| D-5 | UI อยู่ใน `admin-dashboard/` ของ License Manager ขณะที่ ARCHITECTURE.md (ร่าง) วาด 06-BUSINESS-CONSOLE เป็น React SPA แยก | ใช้ admin-dashboard เดิม; API ใช้กับ SPA ในอนาคตได้โดยไม่ต้องแก้ |

---

# BT-06.01.02 — Organization Management

ต่อจากหน้า "ลูกค้า" เดียวกัน (ปุ่ม "สร้างองค์กร", ปุ่ม "เพิ่มสมาชิก" และปุ่มในตารางสมาชิก)

| ทำอะไร | API | bt_admin | bt_sales | bt_support |
|---|---|---|---|---|
| สร้างองค์กรให้ลูกค้าที่ฝ่ายขายดูแล | `POST /v1/admin/organizations` (Idempotency-Key บังคับ) | ✓ | ✓ | 403 |
| เพิ่มสมาชิก (org_admin / org_member) | `POST …/{id}/members` | ✓ | ✓ | 403 |
| เปลี่ยนบทบาท org_admin ↔ org_member | `PATCH …/{id}/members/{user_id}` | ✓ | ✓ | 403 |
| นำสมาชิกออก | `DELETE …/{id}/members/{user_id}?version=` | ✓ | ✓ | 403 |
| โอนความเป็นเจ้าของ | `POST …/{id}/owner` | ✓ | 403 | 403 |

กติกา

- เจ้าของหรือสมาชิกต้อง**สมัครบัญชีบนเว็บไซต์แล้ว** (ไม่พบ → 404 พร้อมข้อความให้สมัครก่อน, บัญชีปิดแล้ว → 409) ระบบไม่สร้างบัญชีแทนลูกค้า เพื่อให้การยอมรับข้อตกลงเป็นของเจ้าตัว
- ทุกคำสั่งที่เปลี่ยนสมาชิกต้องส่ง `version` ขององค์กร เก่า → 409 และไม่เปลี่ยนอะไร · สำเร็จแล้ว version +1
- องค์กรมีเจ้าของได้ 1 คน เปลี่ยนได้ทางการโอนเท่านั้น เจ้าของนำออกหรือลดบทบาทไม่ได้ (409) · เจ้าของเดิมเป็น org_admin หลังโอน · โอนให้บัญชีที่ปิดแล้วไม่ได้
- สมาชิกใช้ License ขององค์กรได้ทันที และใช้ไม่ได้ทันทีเมื่อถูกนำออก (มี test)
- Audit: `organization.create`, `organization.member_add`, `organization.member_role`, `organization.member_remove`, `organization.owner_transfer` (เก็บ user_id ไม่เก็บอีเมล)
- `members[].user_id` เพิ่มใน response (OpenAPI 0.7.0)

**ไม่ได้ทำโดยตั้งใจ (รอตัดสินใจ D-6):** ลบ / รวมองค์กร เพราะมี License และคำสั่งซื้ออ้างอิงอยู่ · การเชิญคนที่ยังไม่มีบัญชีอยู่ใน BT-06.01.03

---

# BT-06.01.03 — User Management (บัญชีลูกค้า)

แท็บ "ผู้ใช้" ใน admin-dashboard · API `/v1/admin/users*` (OpenAPI 0.8.0)

| ทำอะไร | bt_admin | bt_sales | bt_support |
|---|---|---|---|
| ค้นหา (อีเมล ชื่อ เบอร์ ชื่อองค์กร) กรองสถานะ / ยืนยันอีเมล ดูรายละเอียด | ✓ | ✓ | ✓ |
| ล็อกบัญชี (ต้องมีเหตุผล) — ออกจากระบบทุกเครื่องทันที | ✓ | 403 | ✓ |
| ปลดล็อก (ทั้งล็อกโดยเจ้าหน้าที่ และล็อกชั่วคราวจากใส่รหัสผิด) | ✓ | 403 | ✓ |
| ออกจากระบบทุกเครื่อง | ✓ | 403 | ✓ |
| ส่งอีเมลยืนยันใหม่ / ส่งลิงก์ตั้งรหัสผ่านใหม่ (5 ครั้ง/ชม./คน) | ✓ | 403 | ✓ |

กติกา

- แสดงเฉพาะบัญชีลูกค้า บัญชีเจ้าหน้าที่ตอบ 404 (จัดการใน RBAC BT-06.01.04)
- เจ้าหน้าที่**ไม่เห็นและไม่ตั้งรหัสผ่าน** และไม่สร้างบัญชีแทนลูกค้า (ลูกค้าสมัครและยอมรับข้อตกลงเอง)
- ล็อกบัญชีไม่แตะ License / Activation: แอปในเครื่องยังใช้สิทธิ์ตาม lease ต่อได้ หากต้องหยุดใช้งานให้ระงับ License
- บัญชีที่ปิด / ลบข้อมูลแล้ว: ไม่แสดงข้อมูลส่วนบุคคล ค้นหาด้วยอีเมล / เบอร์ไม่เจอ ทุกคำสั่งตอบ 409
- Audit: `account.admin_lock` (พร้อมเหตุผล), `account.admin_unlock`, `account.admin_signout`, `account.admin_verification_email`, `account.admin_password_reset` · ล็อกซ้ำไม่สร้าง audit ซ้ำ

**ยังไม่ทำ (รอ D-7):** เชิญคนที่ยังไม่มีบัญชีเข้าองค์กรทางอีเมล — ต้องมีหน้ารับคำเชิญบนเว็บไซต์ (01-WEBSITE) ซึ่งอยู่นอกขอบเขต
