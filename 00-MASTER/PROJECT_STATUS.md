# Project Status

**อัปเดต:** 2026-12-13 — สถานะจากไฟล์จริงใน workspace (ความคืบหน้ารายงานใน Checklist V5 แยกต่างหาก)

| Step | ระบบ | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-01 | 00-MASTER | 🟡 กำลังทำ | Blueprint ฉบับ 0.1, เอกสาร Architecture / Standard เป็นร่าง |
| BT-02 | 01-WEBSITE | 🟡 กำลังทำ | 19 หน้า (Products / Solutions / Enterprise / About / Contact / Download / Docs / Legal ร่าง), build + verify ผ่าน, รอ deploy / โดเมน / ช่องทางติดต่อ |
| BT-03 | 02-LICENSE-MANAGER | ⚪ ยังไม่เริ่ม | |
| BT-04 | 03-VISION-FORGE | ⚪ ยังไม่เริ่ม | |
| BT-05 | 04-VISION-RUNTIME | ⚪ ยังไม่เริ่ม | |
| BT-06 | Integration & Testing | ⚪ ยังไม่เริ่ม | |
| BT-07 | 05-TGTS | ⚪ ยังไม่เริ่ม | TGTS อยู่ใน repo แยก |
| BT-08 | 06-BUSINESS-CONSOLE | ⚪ ยังไม่เริ่ม | |
| BT-09 | 07-SHARED | 🟡 กำลังทำ | มีโลโก้ (PNG lockup, SVG) |
| BT-10 | 08-INFRASTRUCTURE | 🟡 กำลังทำ | Docker Compose + nginx gateway, ยังไม่มี HTTPS / Domain |
| BT-11 | 09-ENTERPRISE-PROJECTS | ⚪ ยังไม่เริ่ม | |

## ประวัติ

- **2026-12-13** — BT-02.01: เพิ่มหน้าเว็บตาม Checklist, สถานะผลิตภัณฑ์ตามจริง, ปิด Download, SEO (sitemap / robots / meta), mobile menu, security headers, สคริปต์ `npm run verify`

- **2026-12-13** — จัดโครงสร้างโฟลเดอร์ตาม Roadmap (BT-01–BT-11), เริ่มใช้ Git, ย้ายไฟล์ข้อมูลลับออกจาก workspace
