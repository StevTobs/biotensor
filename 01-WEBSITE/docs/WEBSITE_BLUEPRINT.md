# BIOTENSOR AI FORGE Website Blueprint

## รุ่นแรก

เว็บไซต์ static สำหรับแนะนำ BIOTENSOR AI FORGE และผลิตภัณฑ์หลัก 2 รายการ โดยใช้ Astro + TypeScript

### หน้าที่ส่งมอบ

| Path | Checklist | หมายเหตุ |
|---|---|---|
| `/` | BT-02.01.03 | Home: workflow, ผลิตภัณฑ์ 3 รายการ, Solutions, CTA |
| `/products/` | BT-02.01.04 | Vision Forge, Vision Runtime, TGTS |
| `/products/vision-forge/` | BT-02.01.05, .24 | รวม Lite / Professional / Enterprise |
| `/products/vision-runtime/` | BT-02.01.25 | Free / Pro |
| `/products/tgts/` | BT-02.01.26 | สถานะ Pilot |
| `/solutions/` + 3 หน้าย่อย | BT-02.01.06–.09 | Agriculture & Aquaculture, Manufacturing, Quality Inspection |
| `/case-studies/` | BT-02.01.10 | ยังไม่มีกรณีศึกษา (แสดงตามจริง) |
| `/download/` | BT-02.01.11, .32 | ปิดดาวน์โหลดจนกว่า License Manager พร้อม |
| `/docs/` | BT-02.01.15 | รายการเอกสารที่จะมา |
| `/contact/` | BT-02.01.14 | ช่องทางอ่านจาก `src/data/site.ts` — ว่างอยู่จนกว่าจะยืนยัน |
| `/enterprise/` | BT-02.01.27 | |
| `/about/` | BT-02.01.28 | |
| `/legal/privacy/`, `/legal/terms/`, `/legal/eula/` | BT-02.01.16–.18 | **ฉบับร่าง** ติดป้ายและ `noindex` ต้องให้นักกฎหมายตรวจก่อนใช้จริง |
| `/404.html`, `/sitemap.xml`, `/robots.txt` | BT-02.01.19 | sitemap / canonical สร้างเมื่อกำหนด `SITE_URL` |

### ข้อมูลกลาง

- `src/data/site.ts` — สถานะผลิตภัณฑ์ (BT-02.01.30), `downloadsOpen` (BT-02.01.32), ช่องทางติดต่อ แก้ที่ไฟล์นี้ที่เดียว
- `src/components/T.astro` — ข้อความสองภาษา (`en` / `th`) ใช้กับ language toggle เดิม

### แนวทางภาพและเนื้อหา

- สีหลัก: Deep Ink `#0B1220`, Mint `#39E6B0`
- ใช้โลโก้ `public/brand/biotensor-ai-forge-horizontal-dark.png`
- เมนูใช้พื้น Midnight Ink และใช้โลโก้ต้นฉบับผ่าน white treatment โดยคงจุดสี Mint ไว้
- ภาพประกอบ Hero อยู่ที่ `public/images/vision-forge-input-mask.png` และมีคำบรรยาย “ภาพประกอบการทำงานของ Segmentation”
- ข้อความภาษาไทยเป็นหลัก และคงชื่อผลิตภัณฑ์เป็นภาษาอังกฤษ
- CTA รุ่นแรก: “ดูผลิตภัณฑ์” และ “ดูรายละเอียด”
- เนื้อหาอ้างอิงจาก `00-MASTER/BIOTENSOR_MASTER_BLUEPRINT.md` โดยส่วน TGTS Edge, TGTS Server และระบบวัดอยู่นอกขอบเขตเว็บไซต์รอบนี้

## ข้อมูลที่รอเพิ่มก่อนเผยแพร่จริง

- โดเมนเว็บไซต์จริงและช่องทางติดต่อ
- ลิงก์ดาวน์โหลดตัวติดตั้งและข้อมูลเวอร์ชัน
- รายละเอียดฟีเจอร์ Lite / Pro และเงื่อนไขสิทธิ์ใช้งาน
- ภาพหน้าจอผลิตภัณฑ์หรือภาพผลวัด TGTS จริง (repository ปัจจุบันมีเฉพาะโลโก้ จึงแสดงพื้นที่ตัวอย่างที่ติดป้ายชัดเจนว่าไม่ใช่ข้อมูลจริง)
- เกณฑ์ความแม่นยำและรายละเอียดการตรวจสอบของ TGTS

## นอกขอบเขตของเว็บไซต์รอบนี้

- ไม่สร้างโฟลเดอร์หรือโค้ดสำหรับ TGTS Edge หรือ TGTS Server
- ไม่สร้างระบบจำลองกล้อง การคาลิเบรต AI inference หรือการส่งข้อมูล
- ไม่แก้ไข repository ของ TGTS

## วิธีรันและทดสอบ

```bash
cd 01-WEBSITE
npm ci
npm run dev                  # http://localhost:4321/
npx astro check              # type check
npm run build && npm run verify   # ตรวจลิงก์ภายใน, ข้อความ EN/TH ครบ, ไม่มีราคา, หน้าร่างเป็น noindex
SITE_URL=https://<domain> npm run build   # เมื่อมีโดเมนจริง: เปิด canonical และ sitemap
```

เปิด `http://localhost:4321/`

รันผ่าน Docker (จากราก workspace):

```bash
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build
```

เปิด `http://localhost/`
