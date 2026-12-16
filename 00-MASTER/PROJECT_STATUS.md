# Project Status

**อัปเดต:** 2026-12-13 — สถานะจากไฟล์จริงใน workspace (ความคืบหน้ารายงานใน Checklist V5 แยกต่างหาก)

| Step | ระบบ | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-01 | 00-MASTER | 🟡 กำลังทำ | Blueprint ฉบับ 0.1, เอกสาร Architecture / Standard เป็นร่าง |
| BT-02 | 01-WEBSITE | 🟡 กำลังทำ | 24 routes TH/EN + ระบบบัญชี / Download เชื่อม License Server (e2e ในเครื่อง 21/21) · production `d27ed4f` (HTTPS + License Server, ระบบบัญชี + Legal ฉบับใช้งาน ขึ้นแล้ว 2026-12-13) · ติดขัด: ชื่อนิติบุคคล + นักกฎหมายตรวจ Legal (ฉบับใช้งาน `2026-12-13-review` ขึ้นแล้ว), Case Studies จริง, ช่องทาง Contact Sales · ตาราง: `01-WEBSITE/docs/BT-02.01-REVIEW.md` |
| BT-03 | 02-LICENSE-MANAGER | 🟢 ตรวจรับแล้ว (Checklist 51/51, เจ้าของอนุมัติ 2026-12-16) | production: License Server + ระบบบัญชี + Download Vision Forge 0.1.4 (Windows + Mac preview, เลือกไฟล์ตาม platform, migration 0012) (main `d10ee36`, 2026-12-16) · cron ลบข้อมูล / backup + log ≤ 1 ปี ติดตั้งแล้ว · ค้าง: ให้ผู้ใช้เดิมยอมรับข้อตกลงใหม่ (ออกแบบแล้ว), code sign ตัวติดตั้ง |
| BT-04 | 03-VISION-FORGE | 🟢 ตรวจรับแล้ว (Checklist 137/137: BT-04.01–04.07) | production: Vision Forge **0.1.4** บนหน้า Download — Windows `.exe` + Mac (Apple silicon) `.dmg` รุ่นทดลอง (main `d10ee36`, 2026-12-16) · Windows อัปเดตตัวเองได้ตั้งแต่ 0.1.4 (manifest ลงลายเซ็น Ed25519 บน GitHub Releases `forge-update`) · ล่าสุด: ผลทดสอบวิดีโอแสดงบนวิดีโอพร้อมกรอบ ไม่มีตารางรายเฟรม (PR #56) · ยังไม่ได้ทดสอบ: กล้องจริง, วิดีโอจากงานจริง, Windows 10, network drive, การอัปเดตผ่านหน้าจอจริง (รอรุ่น 0.1.5) · ค้าง: code signing ตัวติดตั้ง Windows, notarize ของ Apple, ความแม่นยำวัดด้วยรูปสังเคราะห์เท่านั้น |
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

### BT-02.01.03 Corporate Home Page — 2026-12-13

- **Commit ที่ตรวจ:** `00b1c6b`, `734b0f3` (branch `bt-02.01.03-corporate-home`, push แล้ว ยังไม่ merge main)
- **ไฟล์:** `01-WEBSITE/src/pages/index.astro`, `src/content/home.ts`, `src/components/LocalizedText.astro`, `ProductAvailability.astro`, `src/styles/home.css`, `global.css`, `tokens.css` (สร้างจาก 07-SHARED), `src/layouts/Layout.astro`, `tests/home.browser.mjs` · รายละเอียดใน `01-WEBSITE/docs/BT-02.01.03-REVIEW.md`
- **เนื้อหา:** ครบ 9 ส่วน (Navigation, Hero, Core Technology, Product Ecosystem, How It Works, Why BIOTENSOR, Industry Solutions, Enterprise Contact, Footer) · แยก Vision Forge (สร้าง) / Vision Runtime (ใช้งาน) · ไม่มีราคา, download, ลูกค้าอ้างอิง, testimonial หรือ metric ที่แต่งขึ้น · สถานะผลิตภัณฑ์ทั้ง 4 เป็น Coming Soon ตามที่เจ้าของโครงการกำหนด
- **ตรวจแล้ว:** `npm run build` ผ่าน · `astro check` 0 error · lint (tokens + Prettier) ผ่าน · Playwright 48 กรณี (4 routes × 2 ภาษา × 360/390/768/1024/1440/1920 px) ไม่มี overflow / ภาพเสีย / console error · axe WCAG A/AA 8 audits 0 violations · แก้ flow How It Works ตัดบรรทัดที่ 360/390 px
- **ยังไม่ได้ทดสอบ:** Lighthouse, browser อื่นนอกจาก Chromium, screen reader, Docker smoke test, deployment
- **ตัดสินใจแล้ว (2026-12-13):** domain `https://www.biotensor.tech` · สถานะผลิตภัณฑ์ทั้ง 4 = Coming Soon
- **การตัดสินใจที่ยังเปิด:** ช่องทางติดต่อฝ่ายขาย · npm audit moderate 4 รายการ (Astro → svgo chain) · `$id` ใน 07-SHARED schemas ยังเป็น biotensor.ai
- **ตรวจรับ:** รอเจ้าของโครงการ — ยังไม่ติ๊กใน Checklist V5

### BT-02.01 Website pages (BT-02.01.04–09, 14, 15, 19, 20) — 2026-12-13

- **Branch:** `bt-02.01-website-completion` · รายละเอียดและตารางสถานะ: `01-WEBSITE/docs/BT-02.01-REVIEW.md`
- **ตรวจแล้ว:** build 11 หน้า · `astro check` 0 error · lint ผ่าน · Playwright 120 กรณี + axe 20 audits 0 violations · Docker build + smoke test ในเครื่องผ่าน
- **ติดขัด:** 10 Case Studies (ไม่มีข้อมูลจริง) · 11–13 Download / Email (รอตัวติดตั้งและ BT-03) · 14 ช่องทางฝ่ายขาย · 16–18 เนื้อหากฎหมาย · 21 License Manager · 22–23 สิทธิ์เข้าเซิร์ฟเวอร์ `www.biotensor.tech` และ HTTPS
- **รวมกับ `origin/bt-02.01-website`** และ deploy ขึ้น production แล้ว (`DEPLOYED_COMMIT=57f9f0a`, HTTP) · ตรวจบนโดเมนจริงแล้ว 0 console error · HTTPS เตรียม config ไว้ ยังไม่ได้ใช้งาน
- **ตรวจรับ:** รอเจ้าของโครงการ — ยังไม่ติ๊กใน Checklist V5

### BT-03 License Manager (BT-03.01.01–51) — อัปเดต 2026-12-16

- **สถานะ:** ตรวจรับแล้ว — เจ้าของอนุมัติติ๊ก Checklist BT-03.01.01–51 (2026-12-16) · merge เข้า main ครบ (PR #2–#35) · รายละเอียด `02-LICENSE-MANAGER/docs/`
- **production:** License Server + PostgreSQL หลัง gateway (`/api/license/`) · ระบบบัญชีบนเว็บ (cookie session, เบอร์โทรบังคับ) · Lite trial 7 วัน · Download Vision Forge 0.1.0 ผ่านลิงก์ครั้งเดียว (X-Accel-Redirect ไม่มี URL สาธารณะ) · SMTP Resend · cron retention / backup prune + journald ≤ 1 ปี
- **ทดสอบ:** pytest SQLite 325 ผ่าน / 6 ข้าม (PG-only) · CI ของ BT-03 ผ่าน · smoke test ผ่าน gateway หลัง deploy ทุกครั้ง · E2E download ผ่าน nginx 20/20
- **ยังไม่ได้ทดสอบ:** load test, pentest ภายนอก, staging แยก, ดาวน์โหลดจากหน้า Download Center จริง (รอ BT-02)
- **ค้าง / ต้องตัดสินใจ:** ให้ผู้ใช้เดิมยอมรับข้อตกลงฉบับใหม่ (proposal ใน DECISION_REQUIRED.md) · code sign ตัวติดตั้ง (SmartScreen เตือน)

### BT-02 เชื่อมเว็บกับ License Server (BT-02.01.11–13, 21 · BT-03.01.50–51 ฝั่งเว็บ) — 2026-12-13

- **Branch:** `bt-02.01-website-completion` (merge `origin/main` b579e42 แล้ว) · รายละเอียด `01-WEBSITE/docs/BT-02.01-ACCOUNT-INTEGRATION.md`
- **หน้า:** สมัคร, เข้าสู่ระบบ/ออก, ลืมรหัสผ่าน, `/account/verify/`, `/account/reset/`, หน้าบัญชี (License + ทดลองใช้ Lite), Download Center อ่าน releases จาก API
- **ตรวจแล้ว:** check 0 error · build 25 หน้า · lint · verify · Playwright static 288 กรณี + axe 48 ครั้ง 0 ปัญหา · e2e กับ License Server จริงในเครื่อง (gateway-localtest + Mailpit) 21/21 ผ่าน รวม SMTP ล่ม, License Server ล่ม, เน็ตหลุด, 429, CSRF
- **ยังไม่ได้ทดสอบ:** production (ยังไม่ deploy: รอ HTTPS + SMTP), ดาวน์โหลดไฟล์จริง (ยังไม่มี release), ปลดเครื่อง, 1408, License หมดอายุบนหน้าเว็บ
- **ต้องตัดสินใจ:** `accept_terms_version` (ตอนนี้ `draft-2026-12-13`), ลำดับ deploy เว็บกับ API, ลิงก์เข้าสู่ระบบใน header, ปุ่มปลดเครื่อง · แจ้ง BT-03: ไม่มี endpoint ส่งลิงก์ยืนยันใหม่
- **ตรวจรับ:** รอเจ้าของโครงการ — ยังไม่ติ๊กใน Checklist V5

## ประวัติ

- **2026-12-13** — จัดโครงสร้างโฟลเดอร์ตาม Roadmap (BT-01–BT-11), เริ่มใช้ Git, ย้ายไฟล์ข้อมูลลับออกจาก workspace
