# สถิติการดาวน์โหลด (BT-06.01.06)

หน้า "ดาวน์โหลด" ใน Admin Dashboard ของ License Manager แสดงสถิติการดาวน์โหลดตัวติดตั้งจากตาราง `downloads`
(1 แถวต่อการดาวน์โหลดจริง เกิดเมื่อใช้ลิงก์ `GET /v1/downloads/{token}`) และ `download_tokens` (ลิงก์ที่ออก)
ไม่มีตารางหรือ service ใหม่ ไม่มี migration

## API

| Endpoint | สิทธิ์ | หมายเหตุ |
|---|---|---|
| `GET /v1/admin/downloads/stats` | `downloads.read` (ทุกบทบาท staff) | JSON ตัวเลขรวม |
| `GET /v1/admin/reports/downloads.csv` | `downloads.export` (bt_admin, bt_sales) | CSV ตัวเลขรวม, บันทึก `admin.report_export` |

พารามิเตอร์ (ทั้งสอง endpoint):

- `from`, `to` — วันที่ UTC (`YYYY-MM-DD`) ค่าเริ่มต้น 30 วันล่าสุดถึงวันนี้ ช่วงยาวสุด 366 วัน; `from` > `to` → 400
- `product` — `vision-forge` หรือ `vision-runtime` (ไม่ระบุ = ทั้งหมด)
- `group` — `day` (ค่าเริ่มต้น), `week` (เริ่มวันจันทร์), `month`

ผลลัพธ์: `total`, `unique_users`, `links_created`, `links_used`, `series` (ทุกช่วงในช่วงวันที่ เติม 0 ให้ช่วงที่ไม่มีข้อมูล),
`by_product`, `by_version`

## ความเป็นส่วนตัว

- ส่งออกเฉพาะตัวเลขรวม ไม่มีอีเมล ชื่อ หรือรหัสผู้ใช้ทั้งใน JSON และ CSV
- CSV ผ่าน `_csv_safe` (กัน formula injection) เหมือนรายงานอื่น
- ต้องการดูว่าลูกค้ารายใดดาวน์โหลด ให้ใช้หน้ารายละเอียดลูกค้า (BT-06.01.01) ซึ่งตรวจสิทธิ์ `customers.read`

## ข้อจำกัด

- นับตามเวลา UTC ไม่ใช่เวลาไทย (วันที่ในกราฟอาจต่างจากเวลาท้องถิ่น 7 ชั่วโมง)
- `unique_users` นับบัญชี ไม่ใช่องค์กรหรือเครื่อง
- ไม่มีข้อมูลการติดตั้งจริงหรือ telemetry (ดู BT-06.01.14 ซึ่งเป็น opt-in)

## การทดสอบ

`tests/server/test_download_stats.py` (จำนวน, unique, ลิงก์ที่ใช้/ไม่ใช้, จัดกลุ่ม, พารามิเตอร์ผิด 400, สิทธิ์ 401/403,
CSV ไม่มีอีเมล + audit) และ `tests/e2e/test_dashboard_ui.py::test_download_stats_in_browser`
(กราฟไม่ติด CSP, ตัวกรอง, ลิงก์ CSV ตามตัวกรอง, เน็ตหลุดแล้วลองอีกครั้ง)
