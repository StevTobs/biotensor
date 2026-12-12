# BIOTENSOR Website — BT-02.01.03

เว็บไซต์ static บน Astro + TypeScript ใช้ IBM Plex Sans Thai แบบ self-hosted

```powershell
npm ci
npm run dev
```

เปิด http://localhost:4321/ — ไม่เปิดระบบรับข้อมูลลูกค้า การดาวน์โหลด หรือการชำระเงิน

คำสั่งตรวจสอบ:

```powershell
npm run lint
npm run check
npm run build
npx playwright install chromium
npm test
```

`lint` ตรวจ generated tokens และรูปแบบด้วย Prettier; `check` ตรวจ Astro/TypeScript
ยังไม่ได้เพิ่ม ESLint และไม่มี automated tests เดิมก่อนงานนี้

`npm test` เปิด static server จาก `dist/` ชั่วคราว ทดสอบด้วย headless Chromium แล้วปิด browser/server
ต้อง build ก่อนรัน สามารถกำหนด `PW_BROWSER_PATH` เป็น executable ของ Chromium ที่ติดตั้งแล้ว
ผล JSON และภาพ Desktop/Mobile ทั้งสองภาษาอยู่ใน `docs/evidence/BT-02.01.03/`

เมื่อแก้ shared design tokens ให้รัน `node tools/sync-tokens.mjs` จากโฟลเดอร์นี้ แล้วตรวจ/commit สำเนาที่สร้างให้ตรงต้นฉบับ

ขอบเขตและผลตรวจรับอยู่ใน [Website Blueprint](docs/WEBSITE_BLUEPRINT.md) และ [BT-02.01.03 Review](docs/BT-02.01.03-REVIEW.md)
