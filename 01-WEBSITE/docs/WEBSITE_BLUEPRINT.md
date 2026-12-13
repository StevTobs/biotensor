# BIOTENSOR AI FORGE Website Blueprint

## Corporate Home — BT-02.01.03 (2026-12-13)

- ปรับเฉพาะ Home และ shared Layout/CSS ที่จำเป็นบน Astro + TypeScript เดิม ไม่เพิ่ม route
- Home แนะนำ Vision Forge, Vision Runtime, TGTS และ Enterprise Services; หน้าผลิตภัณฑ์เดิมยังมี 2 รายการ
- โครงสร้าง: Navigation → Hero → Core Technology → Product Ecosystem → How It Works → Why BIOTENSOR → Industry Solutions → Enterprise Contact → Footer
- คงโลโก้และ IBM Plex Sans Thai เดิม ใช้สีจาก Design System ปรับ contrast ของข้อความบนพื้นสว่าง
- คงค่าเริ่มต้น English และปุ่มสลับไทย/อังกฤษเดิม แยกเนื้อหา Home ใน `src/content/home.ts`
- สถานะเปิดให้ใช้ของทั้ง 4 ผลิตภัณฑ์เป็น **TBD** ไม่อนุมานจากการมีหน้าแนะนำ แสดง “Availability to be confirmed”
- Vision Forge / Runtime และเทคโนโลยีเป็นขอบเขตตามแผน; TGTS ยังไม่มีหลักฐาน readiness ใน workspace นี้
- Explore Products ไปยัง Product Ecosystem; Contact Sales ไปยังข้อความแจ้งว่ายังไม่มีช่องทางติดต่อที่ยืนยัน ไม่สร้าง email/form ขึ้นเอง
- Documentation / Privacy / Terms แสดงสถานะจัดเตรียมเป็นข้อความ ไม่สร้างหน้าหรือลิงก์ที่ยังไม่มี
- Hero ใช้ภาพตัวอย่างเดิม แปลง responsive WebP ตอน build และระบุ Sample ชัดเจน
- `src/styles/tokens.css` เป็น generated mirror ของ shared tokens เพื่อรองรับ Docker build context เดิม ตรวจด้วย `node tools/sync-tokens.mjs --check` ห้ามแก้สำเนาเอง
- รายงานตรวจรับและวิธีทดสอบ: [BT-02.01.03-REVIEW.md](BT-02.01.03-REVIEW.md)

ข้อมูลรุ่นแรกด้านล่างเก็บไว้เป็นบริบทของหน้าผลิตภัณฑ์เดิม ข้อกำหนด Home ใช้ส่วน BT-02.01.03 นี้

## รุ่นแรก

เว็บไซต์ static สำหรับแนะนำ BIOTENSOR AI FORGE และผลิตภัณฑ์หลัก 2 รายการ โดยใช้ Astro + TypeScript

### หน้าที่ส่งมอบ

- `/` — ภาพรวมของ BIOTENSOR AI FORGE และทางเข้าสู่ผลิตภัณฑ์
- `/products/` — รายการ Vision Forge และ TGTS
- `/products/vision-forge/` — เตรียมข้อมูล ฝึก ประเมิน และส่งออกโมเดล 3 ประเภท
- `/products/tgts/` — แนะนำ TGTS การติดตามการเติบโตของปลาทับทิมจากภาพ และรูปแบบผลลัพธ์ที่ผู้ใช้จะเห็น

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

## วิธีรัน

```bash
cd 01-WEBSITE
npm ci
npm run dev
```

เปิด `http://localhost:4321/`

รันผ่าน Docker (จากราก workspace):

```bash
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build
```

เปิด `http://localhost/`
