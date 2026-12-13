# Project Status

**อัปเดต:** 2026-12-13 — สถานะจากไฟล์จริงใน workspace (ความคืบหน้ารายงานใน Checklist V5 แยกต่างหาก)

| Step | ระบบ | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-01 | 00-MASTER | ✅ อนุมัติครบ | 49/49 งาน อนุมัติ 2026-12-13 (ดูบันทึก QA) |
| BT-02 | 01-WEBSITE | 🟡 กำลังทำ | 20/32 งานอนุมัติ — 19 หน้า deploy แล้วที่ http://www.biotensor.tech/ (HTTP) ค้าง HTTPS, ช่องทางติดต่อ, เอกสารกฎหมายฉบับจริง, เชื่อม License Manager |
| BT-03 | 02-LICENSE-MANAGER | 🟡 รอตรวจรับ | โค้ด merge แล้ว (PR #2), ยังไม่ deploy, รอข้อตัดสินใจใน `DECISION_REQUIRED.md` |
| BT-04 | 03-VISION-FORGE | ⚪ ยังไม่เริ่ม | |
| BT-05 | 04-VISION-RUNTIME | ⚪ ยังไม่เริ่ม | |
| BT-06 | Integration & Testing | ⚪ ยังไม่เริ่ม | |
| BT-07 | 05-TGTS | ⚪ ยังไม่เริ่ม | TGTS อยู่ใน repo แยก |
| BT-08 | 06-BUSINESS-CONSOLE | ⚪ ยังไม่เริ่ม | |
| BT-09 | 07-SHARED | 🟡 กำลังทำ | มีโลโก้ (PNG lockup, SVG) |
| BT-10 | 08-INFRASTRUCTURE | 🟡 กำลังทำ | Production server รัน gateway + website แล้ว (HTTP), config HTTPS (nginx + Certbot) อยู่ใน repo แต่ยังไม่ได้ออก certificate |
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
- **ตรวจรับ:** เจ้าของโครงการอนุมัติ 2026-12-13

### BT-01.01.14 AI License Review — 2026-12-13

- **ไฟล์:** `AI_LICENSE_REVIEW.md` · ตรวจใบอนุญาตจากแหล่งต้นทาง (Ultralytics, RF-DETR, SAM 2, D-FINE / DEIM, TensorRT SLA) ณ 2026-12-13
- **ผล:** Ultralytics YOLO (AGPL-3.0) และ YOLOv7 / v9 (GPL-3.0) 🔴 ไม่ใช้ · ชุดโมเดลเริ่มต้นเป็น Apache-2.0 ทั้งหมด
- **ข้อจำกัด:** ไม่ใช่ความเห็นทางกฎหมาย · D-FINE / DEIM ต้องตรวจไฟล์ LICENSE ใน repo ก่อนใช้ · รอ L-01–L-03

### BT-01.02 Brand Identity (BT-01.02.04–14) — 2026-12-13

- **ไฟล์:** `07-SHARED/brand-assets/` (โลโก้ 10 SVG, 31 PNG, 2 ICO, `BRAND_GUIDELINE.md`, สคริปต์สร้างใน `tools/`), `07-SHARED/design-system/` (`tokens.json` → `tokens.css`, `components.css`, `preview.html`, `DESIGN_SYSTEM.md`) · ไฟล์โลโก้เดิมย้ายไป `logo/legacy/`
- **การตัดสินใจที่ต้องยืนยัน:** โลโก้หลักคือตัว B คาลิเบรต (ตรงกับ Blueprint และ Header เว็บไซต์) ไม่ใช่ SVG แบบบล็อกที่ใช้เป็น favicon · wordmark วาดใหม่ด้วย IBM Plex Sans Thai · สีใน Blueprint ปรับเป็นค่าที่ใช้จริง (`#070E19`, `#4C83FF`)
- **ตรวจแล้ว:** contrast WCAG 30 คู่ผ่าน (สคริปต์ตรวจพบ `border-strong` 1.76:1 และแก้แล้ว) · render ด้วย Edge headless ทั้งธีม Dark / Light พบและแก้ 2 bug (spinner ไม่แสดง, switch ทับข้อความ) · โลโก้สร้างซ้ำได้ตรงกับไฟล์ที่ commit · ICO มีครบทุกขนาด
- **ข้อจำกัด:** เว็บไซต์ยังใช้โลโก้ / favicon ชุดเดิม (อัปเดตในงาน BT-02) · Component เป็น reference HTML / CSS ส่วน Desktop รอ Tech Stack (T-01)

### BT-01.03 System Architecture (BT-01.03.01–21) — 2026-12-13

- **ไฟล์:** `00-MASTER/architecture/` (13 เอกสาร + `sql/`), `ARCHITECTURE.md` 0.2, `DEVELOPMENT_STANDARD.md` 0.2, Blueprint 0.2, `07-SHARED/api-contracts/` (OpenAPI, 2 JSON Schema, ตัวอย่าง, validator), `.github/workflows/ci.yml`
- **ตรวจแล้ว (ในเครื่อง):** `validate_contracts.py` 37 รายการผ่าน (รวม 10 กรณีข้อมูลผิดที่ต้องถูกปฏิเสธ) · SQLite schema + 11 constraint tests ผ่าน · `astro check` 0 error + `npm run build` ผ่าน · ลิงก์ Markdown 83 ลิงก์ไม่เสีย · ไม่มีราคา / secret pattern ใน history
- **ยังไม่ได้ทดสอบ:** PostgreSQL schema (Docker daemon ไม่ได้เปิด, ทดสอบใน CI job `license-db-schema`) · GitHub Actions ยังไม่เคยรัน (ยังไม่ได้ push)
- **การตัดสินใจที่ต้องอนุมัติ:** Tech Stack T-01–T-05 (Electron + React, Python + FastAPI + PostgreSQL, Caddy, uv, Windows-first)
- **ตรวจรับ:** เจ้าของโครงการอนุมัติ 2026-12-13

### BT-03 License Manager (BT-03.01.01–51) — 2026-12-13

- **Branch:** `feature/bt-03-license-manager` (ยังไม่ merge) · รายละเอียด `02-LICENSE-MANAGER/docs/`
- **ตรวจแล้ว (ในเครื่อง):** pytest SQLite 115 ผ่าน / 1 ข้าม (PG-only) · PostgreSQL 112/112 ผ่าน · Playwright (Edge) ผ่าน · ruff ผ่าน · `validate_contracts.py` 0 problem · pip-audit 0 vulnerability · Docker build + compose + backup/restore + restart smoke test ผ่าน
- **ยังไม่ได้ทดสอบ:** GitHub Actions job `license-manager`, staging จริง (ไม่มี environment), load test, pentest ภายนอก
- **BLOCKED:** BT-03.01.50 (เชื่อมเว็บไซต์ — นอกขอบเขต BT-03)
- **การตัดสินใจที่ต้องอนุมัติ:** D-02, D-03, D-04, D-05, D-09, D-10, D-11, D-12, C-1…C-5 (`02-LICENSE-MANAGER/docs/DECISION_REQUIRED.md`)
- **ตรวจรับ:** รออนุมัติจากเจ้าของโครงการ

### BT-02.01 Website (ติ๊ก 18 งาน) — 2026-12-13

- **Commit ที่ตรวจ:** `e8e934c`, `e9d704e` (branch `bt-02.01-website`, PR #4) · deploy `e8e934c` ขึ้น production แล้ว
- **ติ๊ก:** BT-02.01.03–09, .11, .20, .22, .24–30, .32
- **ตรวจแล้ว:** `astro check` 0 error · `npm run build` 19 หน้า · `npm run verify` ผ่าน (ลิงก์ภายใน, EN/TH ครบ, ไม่มีราคา, หน้าร่าง noindex, ไม่มีลิงก์ดาวน์โหลด) · Docker Compose ในเครื่องและบน server: ทุกหน้า 200, 404 ถูกต้อง, container healthy · screenshot desktop 1440 / mobile 390 (EN + TH) · GitHub Actions 6/6 ผ่านบน PR #4
- **ยังไม่ติ๊ก (เหตุผล):** .10 ยังไม่มีกรณีศึกษาจริง · .12 / .13 / .21 ต้องเชื่อม License Manager · .14 ยังไม่มีช่องทางติดต่อ · .15 ยังไม่มีเอกสารจริง · .16–.18 เป็นฉบับร่าง รอนักกฎหมาย · .19 production ยัง build โดยไม่มี `SITE_URL` (sitemap / canonical ว่าง) · .23 ยังไม่มี HTTPS · .31 contract License ทำใน BT-03 รอตรวจว่าครอบคลุมเว็บไซต์
- **ยังไม่ได้ทดสอบ:** Safari, มือถือจริง
- **ตรวจรับ:** เจ้าของโครงการสั่งอัปเดต Checklist 2026-12-13

## ประวัติ

- **2026-12-13** — BT-02.01: เพิ่มหน้าเว็บตาม Checklist, สถานะผลิตภัณฑ์ตามจริง, ปิด Download, SEO (sitemap / robots / meta), mobile menu, security headers, สคริปต์ `npm run verify`

- **2026-12-13** — จัดโครงสร้างโฟลเดอร์ตาม Roadmap (BT-01–BT-11), เริ่มใช้ Git, ย้ายไฟล์ข้อมูลลับออกจาก workspace
