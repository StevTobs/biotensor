# Audit Log (BT-06.01.10)

ทุกการเปลี่ยนแปลงสำคัญใน License Manager บันทึกลงตาราง `audit_log` ผ่าน `guards.audit()` (ใคร ทำอะไร กับอะไร เมื่อไร
จาก IP ใด request id ใด และรายละเอียดที่ไม่ใช่ข้อมูลลับ) ตารางนี้ **append-only**: บน PostgreSQL ผู้ใช้ฐานข้อมูลของแอปได้สิทธิ์
INSERT และ SELECT เท่านั้น (deployment/) แอปไม่มีคำสั่งแก้หรือลบ audit

## หน้า Audit Log (bt_admin, bt_support)

ตัวกรอง: action (ขึ้นต้นด้วย เช่น `license.` · `%` และ `_` เป็นตัวอักษรธรรมดา), ผู้ทำ (บางส่วนของอีเมล), ประเภทเป้าหมาย, target id,
request id (ใช้ตามรอยคำขอเดียวกันใน log ของเซิร์ฟเวอร์) และช่วงวันที่ (UTC รวมวันสุดท้าย) เรียงจากรายการที่บันทึกล่าสุด

ผู้ทำที่ปิดบัญชีแล้วแสดงเป็น "(บัญชีปิดแล้ว)" แทนอีเมล การกระทำของระบบหรืออุปกรณ์แสดงเป็น "system / device"

## ส่งออก CSV (bt_admin)

`GET /v1/admin/reports/audit.csv` ใช้ตัวกรองเดียวกัน คอลัมน์ id, at, actor, ip, action, target_type, target_id, request_id,
detail (JSON) ไม่เกิน 50,000 แถวต่อครั้ง (มากกว่านั้นตอบ 400 ให้แคบตัวกรอง) ทุกค่าผ่าน `_csv_safe` (กัน formula injection)
และการส่งออกแต่ละครั้งถูกบันทึกเป็น `admin.report_export` พร้อมตัวกรองที่ใช้

## สิ่งที่ไม่เก็บใน audit

รหัสผ่าน, hash, TOTP secret, token, CSRF, เนื้อหาบันทึกภายในของลูกค้า, ข้อความใน Support Ticket และ Release notes
(เก็บเพียงว่ามีการแก้) ดู `tests/server/test_audit_log.py` และ test ของแต่ละหน้าที่ตรวจเรื่องนี้

## เรื่องที่ต้องให้เจ้าของโครงการตัดสินใจ

- ระยะเวลาเก็บ audit: ตอนนี้งาน retention (`privacy.run_retention`) ลบรายการที่เก่ากว่า 365 วัน (`policy.SECURITY_LOG_RETENTION`) ถ้าต้องเก็บนานกว่านั้น ให้ส่งออก CSV ไปเก็บระยะยาวก่อน เจ้าของต้องยืนยันระยะเวลา
- ต้องการ tamper-evidence เพิ่ม (เช่น hash chain หรือส่งสำเนาไป log ภายนอก) หรือพอใจกับสิทธิ์ INSERT/SELECT บน PostgreSQL

## การทดสอบ

`tests/server/test_audit_log.py` (ตัวกรองทุกตัว, wildcard, วันที่ผิด/สลับ 400, สิทธิ์ 401/403, CSV เฉพาะ bt_admin, กัน formula
injection, ไม่มีข้อมูลลับ, การส่งออกถูกบันทึก, จำกัดจำนวนแถว, บัญชีปิดแล้วไม่ถูกระบุชื่อ) และ
`tests/e2e/test_dashboard_ui.py::test_audit_log_in_browser`
