# Project Status

**อัปเดต:** 2026-12-13 — สถานะจากไฟล์จริงใน workspace (ความคืบหน้ารายงานใน Checklist V5 แยกต่างหาก)

| Step | ระบบ | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-01 | 00-MASTER | 🟡 กำลังทำ | Blueprint ฉบับ 0.1, เอกสาร Architecture / Standard เป็นร่าง |
| BT-02 | 01-WEBSITE | 🟡 กำลังทำ | 4 หน้า (Home, Products, Vision Forge, TGTS), TH/EN toggle, build ผ่าน |
| BT-03 | 02-LICENSE-MANAGER | ⚪ ยังไม่เริ่ม | |
| BT-04 | 03-VISION-FORGE | ⚪ ยังไม่เริ่ม | |
| BT-05 | 04-VISION-RUNTIME | ⚪ ยังไม่เริ่ม | |
| BT-06 | Integration & Testing | ⚪ ยังไม่เริ่ม | |
| BT-07 | 05-TGTS | ⚪ ยังไม่เริ่ม | TGTS อยู่ใน repo แยก |
| BT-08 | 06-BUSINESS-CONSOLE | ⚪ ยังไม่เริ่ม | |
| BT-09 | 07-SHARED | 🟡 กำลังทำ | มีโลโก้ (PNG lockup, SVG) |
| BT-10 | 08-INFRASTRUCTURE | 🟡 กำลังทำ | Docker Compose + nginx gateway, ยังไม่มี HTTPS / Domain |
| BT-11 | 09-ENTERPRISE-PROJECTS | ⚪ ยังไม่เริ่ม | |

## บันทึกการตรวจสอบ QA

### BT-01.01.12 Feature Matrix Lite / Professional / Enterprise — 2026-12-13

- **Commit ที่ตรวจ:** `b4fd7f8` (branch `bt-01.01.12-feature-matrix`)
- **ไฟล์:** `FEATURE_MATRIX.md` (ใหม่), `PRODUCT_PORTFOLIO.md`, `BIOTENSOR-Checklist-V5.html`
- **เนื้อหา:** ครอบคลุม Lite / Professional / Enterprise ของ Vision Forge และ Free / Pro ของ Vision Runtime, ทุกแถวระบุที่มา (✅ / 🟡 / ❓), ข้อตัดสินใจ D-01–D-10 ยังเปิดอยู่, ไม่มีราคา (ใช้ Contact Sales)
- **Checklist V5 (`approvedInRepo`):** ทดสอบด้วย Node.js + DOM stub — `BT-01.01.12` ตรงกับงาน "สรุป Feature Matrix ของ Lite / Professional / Enterprise", ติ๊กครั้งแรกครั้งเดียว, ผู้ใช้เอาติ๊กออกแล้วไม่ถูกติ๊กซ้ำ, ข้อมูล localStorage เสียไม่ทำให้หน้าพัง; `node --check` สคริปต์ทั้งหน้าผ่าน
- **Security:** ไม่พบรหัสผ่าน / token / IP / ราคาใน diff
- **ยังไม่ได้ทดสอบ:** เปิดหน้า Checklist ในเบราว์เซอร์จริง
- **ตรวจรับ:** เจ้าของโครงการอนุมัติ BT-01.01.12 เป็น Completed เมื่อ 2026-12-13
- **ข้อสังเกต:** ข้อความ commit `b4fd7f8` ไม่ใช่รูปแบบ Conventional Commits (ไม่แก้ เพราะห้าม rewrite history)

### BT-01.01.13 Commercial License Agreement — 2026-12-13

- **ไฟล์:** `COMMERCIAL_LICENSE_AGREEMENT.md` (ใหม่) — ร่างโครงสร้างสัญญา 15 ข้อ แยกขอบเขตจาก EULA (BT-02.01.18)
- **ตรวจแล้ว:** ไม่มีราคา, ตารางถูกรูปแบบ, ลิงก์ไป `FEATURE_MATRIX.md` ถูกต้อง, เงื่อนไขสิทธิ์และการเป็นเจ้าของตรงกับ Feature Matrix / Portfolio / Checklist (Opt-in Telemetry, ไม่ส่ง Dataset ขึ้น Cloud)
- **ข้อจำกัด:** ยังไม่ผ่านการตรวจของนักกฎหมาย, รอ D-03–D-07, ชื่อนิติบุคคล และผล BT-01.01.14
- **ตรวจรับ:** รออนุมัติจากเจ้าของโครงการ

## ประวัติ

- **2026-12-13** — จัดโครงสร้างโฟลเดอร์ตาม Roadmap (BT-01–BT-11), เริ่มใช้ Git, ย้ายไฟล์ข้อมูลลับออกจาก workspace
