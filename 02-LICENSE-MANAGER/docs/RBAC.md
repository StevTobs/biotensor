# BT-06.01.04 — Role-Based Access Control (เจ้าหน้าที่ BIOTENSOR)

ที่มาเดียวของสิทธิ์: [`server/src/bt_license_server/rbac.py`](../server/src/bt_license_server/rbac.py) · ทุก route ของ `/v1/admin` ขอ permission ผ่าน `need("…")` ไม่อ้างชื่อ role ตรงๆ · `tests/server/test_rbac.py` ตรวจว่าตารางด้านล่างตรงกับโค้ด และทุก route ใช้ permission ที่มีอยู่จริง

## บทบาท

| Role | หน้าที่ |
|---|---|
| `bt_admin` | ผู้ดูแลระบบ: ทุกอย่าง รวมถึงสถานะ License, entitlement, โอนเจ้าขององค์กร, บทบาทเจ้าหน้าที่ |
| `bt_sales` | ฝ่ายขาย: ลูกค้า องค์กร ออก / ต่ออายุ License รายงาน |
| `bt_support` | ฝ่ายสนับสนุน: ผู้ใช้ (ล็อก / ปลดล็อก / อีเมล), Reset เครื่อง, Audit Log |

## ตารางสิทธิ์

| Permission | ความหมาย | bt_admin | bt_sales | bt_support |
|---|---|---|---|---|
| `dashboard.read` | ภาพรวม / ออกจากระบบ | ✓ | ✓ | ✓ |
| `products.read` | ดู catalog ผลิตภัณฑ์ | ✓ | ✓ | ✓ |
| `customers.read` | ดูลูกค้า | ✓ | ✓ | ✓ |
| `customers.edit` | แก้ชื่อ / บันทึกภายในของลูกค้า | ✓ | ✓ | – |
| `customers.export` | ส่งออก customers.csv | ✓ | ✓ | – |
| `organizations.manage` | สร้างองค์กร เพิ่ม / เปลี่ยนบทบาท / นำสมาชิกออก | ✓ | ✓ | – |
| `organizations.transfer_owner` | โอนเจ้าขององค์กร | ✓ | – | – |
| `users.read` | ดูบัญชีลูกค้า | ✓ | ✓ | ✓ |
| `users.manage` | ล็อก / ปลดล็อก / ออกจากระบบทุกเครื่อง / ส่งอีเมลยืนยันหรือรีเซ็ต | ✓ | – | ✓ |
| `licenses.read` | ดู License | ✓ | ✓ | ✓ |
| `licenses.issue` | ออก License | ✓ | ✓ | – |
| `licenses.update` | ต่ออายุ / เปลี่ยน Seat | ✓ | ✓ | – |
| `licenses.change_status` | ระงับ / เปิดใหม่ / เพิกถอน License | ✓ | – | – |
| `licenses.entitlements` | กำหนด custom entitlement | ✓ | – | – |
| `licenses.trial_length` | กำหนดระยะ Trial | ✓ | – | – |
| `licenses.export` | ส่งออก licenses.csv | ✓ | ✓ | – |
| `downloads.read` | ดูสถิติดาวน์โหลด | ✓ | ✓ | ✓ |
| `downloads.export` | ส่งออก downloads.csv | ✓ | ✓ | – |
| `releases.read` | ดูเวอร์ชันโปรแกรม | ✓ | ✓ | ✓ |
| `releases.manage` | ลงทะเบียน / เผยแพร่ / ถอนเวอร์ชัน | ✓ | – | – |
| `tickets.read` | ดู Support Ticket | ✓ | ✓ | ✓ |
| `tickets.manage` | ตอบ / บันทึกภายใน / เปลี่ยนสถานะ Ticket | ✓ | – | ✓ |
| `activations.read` | ดูอุปกรณ์ | ✓ | ✓ | ✓ |
| `activations.reset` | Reset อุปกรณ์ | ✓ | – | ✓ |
| `audit.read` | ดู Audit Log | ✓ | – | ✓ |
| `audit.export` | ส่งออก audit.csv | ✓ | – | – |
| `system.read` | ดูสถานะระบบ | ✓ | – | ✓ |
| `telemetry.read` | ดูสถิติ Telemetry (Opt-in) | ✓ | ✓ | ✓ |
| `staff.read` | ดูเจ้าหน้าที่และบทบาท | ✓ | – | – |
| `staff.manage` | เปลี่ยนบทบาทเจ้าหน้าที่ | ✓ | – | – |

<!-- matrix-end -->

## กติกา

- เข้า `/v1/admin` ได้เฉพาะบัญชีเจ้าหน้าที่ที่มี role อย่างน้อย 1 อย่าง + รหัสผ่าน + TOTP · session cookie HttpOnly, CSRF ทุกคำสั่งที่เปลี่ยนข้อมูล, session 8 ชม. idle 1 ชม.
- ไม่ล็อกอิน / session หมดอายุ → 401 · มีบัญชีแต่ไม่มี role หรือ role ไม่พอ → 403 (BT-LIC-1404)
- สิทธิ์ตรวจทุก request จากฐานข้อมูล เปลี่ยน role แล้วมีผลทันที และ session admin ของคนนั้นถูกปิดเพื่อให้หน้าจอโหลดสิทธิ์ใหม่
- `GET /v1/admin/me` คืน `permissions` ให้หน้าเว็บซ่อนปุ่มที่ใช้ไม่ได้ (ฝั่ง server ยังตรวจเสมอ)
- บทบาทของลูกค้า (org_owner / org_admin / org_member) แยกจากนี้ ใช้กับ License ขององค์กรตัวเองบนเว็บไซต์และในแอป

## จัดการบทบาท (bt_admin)

- สร้างบัญชีเจ้าหน้าที่ด้วย CLI เท่านั้น: `bt-license-admin create-staff --email … --name … --role …` (รหัสผ่านจาก env / prompt, QR ของ authenticator แสดงครั้งเดียวบนเครื่องผู้ดูแล)
- แท็บ "เจ้าหน้าที่" / `PUT /v1/admin/staff/{user_id}/roles` `{roles, expected}`: `expected` คือ role ที่เห็นตอนเปิดหน้า ไม่ตรง → 409 · `roles: []` = ถอนสิทธิ์ทั้งหมด
- ห้ามให้ role กับบัญชีลูกค้า (404) · ห้ามถอน bt_admin ของตัวเอง และต้องเหลือ bt_admin ที่มี authenticator อย่างน้อย 1 คน (409)
- Audit: `staff.create` (CLI), `staff.roles` (before / after, ผู้ทำ, IP)
