# BT-06.01.05 — License Management (Admin Console)

แท็บ "License" ของ admin-dashboard และ API `/v1/admin/licenses*` สร้างใน BT-03.01.37–47 งานนี้ตรวจช่องว่างสำหรับการใช้งานเป็น Cloud & Admin Dashboard และเติมส่วนที่ขาด

## สิ่งที่มีและใครทำได้ (ตาม [RBAC.md](RBAC.md))

| งาน | สิทธิ์ | มาจาก |
|---|---|---|
| ค้นหา / กรอง ผลิตภัณฑ์ Edition สถานะ องค์กร | ทุก role | BT-03 + BT-06.01.05 (`organization_id` ใน UI) |
| กรอง License ที่ active และหมดอายุภายใน 30 / 60 / 90 วัน (`expiring_within_days`) | ทุก role | **BT-06.01.05** |
| ออก License จากคำสั่งซื้อ (Idempotency-Key) | bt_admin, bt_sales | BT-03 |
| ต่ออายุ / เปลี่ยน Seat | bt_admin, bt_sales | BT-03 |
| ระงับ / เปิดใหม่ / เพิกถอน (ต้องมีเหตุผล), custom entitlement, ระยะ Trial | bt_admin | BT-03 |
| แก้ / เพิ่มเลขคำสั่งซื้อ (`order_reference`) | bt_admin, bt_sales | **BT-06.01.05** |
| ประวัติการเปลี่ยนแปลงในหน้ารายละเอียด (50 รายการจาก Audit Log) | ทุก role | **BT-06.01.05** |
| ส่งออก licenses.csv | bt_admin, bt_sales | BT-03 |

## กันการแก้ทับกัน

License มี `updated_at` ความละเอียดระดับ microsecond หน้าเว็บส่ง `expected_updated_at` ไปกับทุก PATCH ถ้ามีคนบันทึกก่อน → 409 BT-LIC-4429 ไม่บันทึกอะไร และหน้าเว็บโหลดข้อมูลล่าสุด ไคลเอนต์เดิมที่ไม่ส่งฟิลด์นี้ทำงานเหมือนเดิม (OpenAPI 0.10.0)

## แก้ข้อบกพร่อง

ปุ่ม "ดู License" ในหน้าลูกค้าเดิมค้นด้วย**ชื่อ**องค์กร จึงแสดง License ขององค์กรอื่นที่ชื่อคล้ายกันปนมาด้วย ตอนนี้กรองด้วย `organization_id` และแสดงป้าย "เฉพาะองค์กร: …" พร้อมปุ่มแสดงทุกองค์กร

## ทดสอบ

`tests/server/test_license_management.py` (409, เลขคำสั่งซื้อ + audit, ประวัติ, ตัวกรองใกล้หมดอายุ, องค์กรชื่อซ้ำ, สิทธิ์) · `tests/e2e/test_dashboard_ui.py::test_license_management_in_browser`
