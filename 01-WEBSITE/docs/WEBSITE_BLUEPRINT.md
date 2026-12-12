# BIOTENSOR AI FORGE Website Blueprint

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
