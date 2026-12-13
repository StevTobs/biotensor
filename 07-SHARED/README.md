# 07-SHARED (BT-09 · P1)

ไฟล์ที่หลายระบบใช้ร่วมกันจริง

| โฟลเดอร์ | เนื้อหา |
|---|---|
| `brand-assets/` | โลโก้ฉบับ Finalize (SVG / PNG / ICO), App Icon และ [BRAND_GUIDELINE.md](brand-assets/BRAND_GUIDELINE.md) · สร้างใหม่ด้วยสคริปต์ใน `brand-assets/tools/` · เว็บไซต์ยังใช้สำเนาเดิมใน `01-WEBSITE/public/brand/` (อัปเดตในงาน BT-02) |
| `brand-assets/third-party/` | ไฟล์จากภายนอก **ยังไม่ได้ตรวจสิทธิ์ใช้งาน** ห้ามนำไปเผยแพร่จนกว่าจะตรวจ license |
| `design-system/` | Tokens (`tokens/tokens.json`), UI Component Library (`components/`), `preview.html` และ [DESIGN_SYSTEM.md](design-system/DESIGN_SYSTEM.md) — Deep Ink `#070E19`, Mint `#39E6B0`, Soft White `#F4F7F6`, Blue `#4C83FF` |
| `api-contracts/` | สเปก API ระหว่างระบบ (Website ↔ License, Forge → Runtime, TGTS) |
| `shared-sdk/` | โค้ดที่ใช้ร่วมกัน |
